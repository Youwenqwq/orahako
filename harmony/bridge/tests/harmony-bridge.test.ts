import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NATIVE_HOST_BRIDGE_GLOBAL_KEY } from "@orahako/sdk"
import { createHarmonyHostBridge } from "../src/index"

const documentStartDispatch: unknown = Reflect.get(globalThis, "__ORAHAKO_HARMONY_DISPATCH__")
const documentStartResolve: unknown = Reflect.get(globalThis, "__ORAHAKO_HARMONY_RESOLVE__")

const mocks = vi.hoisted(() => ({
  postCall: vi.fn(),
  capabilitiesDescribe: vi.fn(),
  capabilitiesAcquire: vi.fn(),
  capabilitiesRelease: vi.fn(),
  capabilitiesInvoke: vi.fn(),
  getSupportedAbis: vi.fn(),
  httpRequest: vi.fn(),
  httpCancel: vi.fn(),
  getAppInfo: vi.fn(),
  getDeviceInfo: vi.fn(),
  getLaunchUrl: vi.fn(),
  exitApp: vi.fn(),
}))

function invokeMock(method: string, payloadJson: string): Promise<string> {
  if (method === "capabilitiesDescribe") return mocks.capabilitiesDescribe()
  if (method === "capabilitiesAcquire") {
    const args = JSON.parse(payloadJson) as { id: string }
    return mocks.capabilitiesAcquire(args.id)
  }
  if (method === "capabilitiesRelease") {
    const args = JSON.parse(payloadJson) as { token: string }
    return mocks.capabilitiesRelease(args.token)
  }
  if (method === "capabilitiesInvoke") {
    const args = JSON.parse(payloadJson) as {
      id: string
      method: string
      payload?: Record<string, unknown>
    }
    return mocks.capabilitiesInvoke(args.id, args.method, JSON.stringify(args.payload ?? {}))
  }
  if (method === "getSupportedAbis") return mocks.getSupportedAbis()
  if (method === "httpRequest") return mocks.httpRequest(payloadJson)
  if (method === "httpCancel") {
    const args = JSON.parse(payloadJson) as { callId: number }
    return Promise.resolve(mocks.httpCancel(args.callId)).then(() => "{}")
  }
  if (method === "getAppInfo") return mocks.getAppInfo()
  if (method === "getDeviceInfo") return mocks.getDeviceInfo()
  if (method === "getLaunchUrl") return mocks.getLaunchUrl()
  if (method === "exitApp") {
    return Promise.resolve(mocks.exitApp()).then(() => "{}")
  }
  return Promise.reject(new Error(`Unknown mock method: ${method}`))
}

const rawBridge = {
  postCall(callId: number, method: string, payloadJson: string, token: string) {
    mocks.postCall(callId, method, payloadJson, token)
    const resolve = Reflect.get(globalThis, "__ORAHAKO_HARMONY_RESOLVE__") as (
      id: number,
      ok: boolean,
      payload: string
    ) => void
    Promise.resolve()
      .then(() => invokeMock(method, payloadJson))
      .then(
        (result) => resolve(callId, true, result ?? "{}"),
        (error: unknown) =>
          resolve(callId, false, error instanceof Error ? error.message : String(error))
      )
  },
}

function dispatch(eventName: string, payload: unknown): void {
  const handler = Reflect.get(globalThis, "__ORAHAKO_HARMONY_DISPATCH__") as (
    name: string,
    payloadJson: string
  ) => void
  handler(eventName, JSON.stringify(payload))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.exitApp.mockResolvedValue(undefined)
  mocks.httpCancel.mockResolvedValue(undefined)
  Reflect.set(globalThis, "__ORAHAKO_HARMONY_DISPATCH__", documentStartDispatch)
  Reflect.set(globalThis, "__ORAHAKO_HARMONY_RESOLVE__", documentStartResolve)
  Reflect.set(globalThis, "__ORAHAKO_HARMONY_RAW__", rawBridge)
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, "__ORAHAKO_HARMONY_RAW__")
  Reflect.deleteProperty(globalThis, NATIVE_HOST_BRIDGE_GLOBAL_KEY)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("HarmonyOS host bridge installation", () => {
  it("installs without eagerly reading the raw ArkWeb proxy", async () => {
    let rawReads = 0
    Object.defineProperty(globalThis, "__ORAHAKO_HARMONY_RAW__", {
      configurable: true,
      get() {
        rawReads += 1
        throw new Error("Raw proxy was read before document initialization")
      },
    })

    vi.resetModules()
    // Exercise the actual document-start module loading boundary after installing the getter.
    const lazyAdapter = await import("../src/index")
    const bridge = lazyAdapter.createHarmonyHostBridge()
    expect(bridge).toMatchObject({
      platform: "harmony",
      isNative: true,
      platformLabel: "HarmonyOS",
    })
    expect(rawReads).toBe(0)

    await import("../src/entry")
    expect(Reflect.get(globalThis, NATIVE_HOST_BRIDGE_GLOBAL_KEY)).toMatchObject({
      platform: "harmony",
      isNative: true,
    })
    expect(rawReads).toBe(0)
  })

  it("reports a missing raw proxy when a native operation is invoked", async () => {
    Reflect.deleteProperty(globalThis, "__ORAHAKO_HARMONY_RAW__")
    await expect(createHarmonyHostBridge().capabilities.describe()).rejects.toThrow(
      "HarmonyOS native bridge is not available"
    )
  })
})

describe("capabilities and native events", () => {
  it("passes the document-start bridge token to every native call", async () => {
    mocks.capabilitiesDescribe.mockResolvedValue(JSON.stringify({ capabilities: [] }))
    await createHarmonyHostBridge().capabilities.describe()

    expect(mocks.postCall).toHaveBeenCalledWith(
      expect.any(Number),
      "capabilitiesDescribe",
      "{}",
      ""
    )
  })

  it("settles through standard Promises and releases a call after a synchronous proxy failure", async () => {
    mocks.postCall.mockImplementationOnce(() => {
      throw new Error("synchronous proxy failure")
    })
    const bridge = createHarmonyHostBridge()
    await expect(bridge.capabilities.describe()).rejects.toThrow("synchronous proxy failure")

    mocks.capabilitiesDescribe.mockResolvedValue(JSON.stringify({ capabilities: [] }))
    await expect(bridge.capabilities.describe()).resolves.toEqual({ capabilities: [] })
  })

  it("enforces the pending-call limit without blocking later settlement", async () => {
    mocks.capabilitiesDescribe.mockResolvedValue(JSON.stringify({ capabilities: [] }))
    const bridge = createHarmonyHostBridge()
    const calls = Array.from({ length: 256 }, () => bridge.capabilities.describe())

    await expect(bridge.capabilities.describe()).rejects.toThrow(
      "Too many pending HarmonyOS native calls"
    )
    expect(mocks.postCall).toHaveBeenCalledTimes(256)
    await expect(Promise.all(calls)).resolves.toHaveLength(256)
  })

  it("allows longer user confirmation for HAP operations only", async () => {
    vi.useFakeTimers()
    mocks.capabilitiesInvoke.mockReturnValue(new Promise<string>(() => {}))
    const bridge = createHarmonyHostBridge()
    const invoke = (method: string) =>
      bridge.capabilities.invoke({ id: "native.ota@1", method, payload: {} })
    const check = expect(invoke("getDebugInstallerInfo")).rejects.toThrow("timed out")
    const pending = invoke("testHarmonyInstaller").catch(() => "timeout")
    const settled = vi.fn()
    void pending.then(settled)
    await vi.advanceTimersByTimeAsync(120_000)
    await check
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(360_000)
    expect(settled).toHaveBeenCalledWith("timeout")
  })

  it("clears an unanswered call after the fallback timeout", async () => {
    vi.useFakeTimers()
    mocks.getAppInfo.mockReturnValueOnce(new Promise<string>(() => {}))
    const bridge = createHarmonyHostBridge()
    const pending = bridge.app!.getInfo()
    const rejection = expect(pending).rejects.toThrow("HarmonyOS native call timed out: getAppInfo")

    await vi.advanceTimersByTimeAsync(120_000)
    await rejection
    mocks.getAppInfo.mockResolvedValueOnce(JSON.stringify({ name: "Orahako" }))
    await expect(bridge.app!.getInfo()).resolves.toEqual({ name: "Orahako" })
  })

  it("serializes capability operations and decodes JSON results", async () => {
    const lease = { token: "lease", id: "native.files", version: 1, dependencies: [] }
    mocks.getSupportedAbis.mockResolvedValue(JSON.stringify({ supportedAbis: ["arm64-v8a"] }))
    mocks.capabilitiesDescribe.mockResolvedValue(
      JSON.stringify({ capabilities: [{ id: "native.files", version: 1 }] })
    )
    mocks.capabilitiesAcquire.mockResolvedValue(JSON.stringify(lease))
    mocks.capabilitiesRelease.mockResolvedValue(JSON.stringify({ released: true }))
    mocks.capabilitiesInvoke.mockResolvedValue(JSON.stringify({ saved: true }))
    const bridge = createHarmonyHostBridge()

    await expect(bridge.capabilities.getSupportedAbis()).resolves.toEqual({
      supportedAbis: ["arm64-v8a"],
    })
    await expect(bridge.capabilities.describe()).resolves.toEqual({
      capabilities: [{ id: "native.files", version: 1 }],
    })
    await expect(bridge.capabilities.acquire({ id: "native.files@1" })).resolves.toEqual(lease)
    await expect(bridge.capabilities.release({ token: "lease" })).resolves.toEqual({
      released: true,
    })
    await expect(
      bridge.capabilities.invoke({
        id: "native.files@1",
        method: "saveImageToGallery",
        payload: { base64: "aW1hZ2U=" },
      })
    ).resolves.toEqual({ saved: true })

    expect(mocks.capabilitiesAcquire).toHaveBeenCalledWith("native.files@1")
    expect(mocks.capabilitiesRelease).toHaveBeenCalledWith("lease")
    expect(mocks.capabilitiesInvoke).toHaveBeenCalledWith(
      "native.files@1",
      "saveImageToGallery",
      '{"base64":"aW1hZ2U="}'
    )
  })

  it("dispatches all event types and removes individual listeners", async () => {
    const bridge = createHarmonyHostBridge()
    const capability = vi.fn()
    const url = vi.fn()
    const back = vi.fn()
    const state = vi.fn()
    const capabilityHandle = await bridge.capabilities.addEventListener(capability)
    await bridge.app!.onUrlOpen(url)
    await bridge.app!.onBackButton(back)
    const stateHandle = await bridge.app!.onStateChange(state)

    dispatch("capabilityEvent", { capabilityId: "native.files", event: "saved", data: { id: 1 } })
    dispatch("appUrlOpen", { url: "orahako://exams" })
    dispatch("backButton", { canGoBack: true })
    dispatch("appStateChange", { isActive: false })
    expect(capability).toHaveBeenCalledWith({
      capabilityId: "native.files",
      event: "saved",
      data: { id: 1 },
    })
    expect(url).toHaveBeenCalledWith({ url: "orahako://exams" })
    expect(back).toHaveBeenCalledWith({ canGoBack: true })
    expect(state).toHaveBeenCalledWith({ isActive: false })

    await capabilityHandle.remove()
    await stateHandle.remove()
    dispatch("capabilityEvent", { capabilityId: "native.files", event: "saved", data: {} })
    dispatch("appStateChange", { isActive: true })
    expect(capability).toHaveBeenCalledOnce()
    expect(state).toHaveBeenCalledOnce()
  })
})

describe("HTTP", () => {
  it("serializes FormData and decodes binary responses with normalized headers", async () => {
    const form = new FormData()
    form.append("key", "photos/test.png")
    form.append(
      "file",
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
      "test.png"
    )
    mocks.httpRequest.mockResolvedValue(
      JSON.stringify({
        status: 201,
        url: "https://example.edu/upload",
        headers: { "X-Upload": "ok", "Set-Cookie": ["a=1", "b=2"] },
        data: "iVBORw==",
        isBase64: true,
      })
    )

    const response = await createHarmonyHostBridge().http!.request({
      method: "POST",
      url: "https://example.edu/upload",
      headers: { "Content-Type": "ignored", "X-Request": "yes" },
      body: form,
      responseType: "arraybuffer",
      followRedirects: false,
      connectTimeout: 1234,
      readTimeout: 5678,
    })

    expect(mocks.httpRequest).toHaveBeenCalledOnce()
    const nativeRequest = JSON.parse(mocks.httpRequest.mock.calls[0][0]) as Record<string, unknown>
    expect(nativeRequest).toMatchObject({
      method: "POST",
      url: "https://example.edu/upload",
      responseType: "arraybuffer",
      followRedirects: false,
      connectTimeout: 1234,
      readTimeout: 5678,
      headers: { "Content-Type": "multipart/form-data", "X-Request": "yes" },
      formData: [
        { type: "string", key: "key", value: "photos/test.png" },
        {
          type: "base64File",
          key: "file",
          value: "iVBORw==",
          fileName: "test.png",
          contentType: "image/png",
        },
      ],
    })
    expect(response.status).toBe(201)
    expect(response.headers).toEqual({ "x-upload": "ok", "set-cookie": "a=1, b=2" })
    expect(response.data).toBe("iVBORw==")
  })

  it("preserves Base64 binary payloads, parses JSON strings once, and omits GET bodies", async () => {
    mocks.httpRequest
      .mockResolvedValueOnce(
        JSON.stringify({
          status: 200,
          headers: { "Content-Type": "image/png" },
          data: "iVBORw==",
          isBase64: true,
        })
      )
      .mockResolvedValueOnce(JSON.stringify({ status: 200, headers: {}, data: '{"ready":true}' }))
      .mockResolvedValueOnce(JSON.stringify({ status: 200, headers: {}, data: '"foo"' }))
    const http = createHarmonyHostBridge().http!

    const blobResponse = await http.request({
      method: "GET",
      url: "https://example.edu/image",
      headers: {},
      body: "must-not-be-sent",
      responseType: "blob",
    })
    expect(blobResponse.data).toBe("iVBORw==")
    expect(JSON.parse(mocks.httpRequest.mock.calls[0][0])).not.toHaveProperty("body")

    await expect(
      http.request({
        method: "GET",
        url: "https://example.edu/json",
        headers: {},
        responseType: "json",
      })
    ).resolves.toMatchObject({ data: { ready: true } })

    await expect(
      http.request({
        method: "GET",
        url: "https://example.edu/json-string",
        headers: {},
        responseType: "json",
      })
    ).resolves.toMatchObject({ data: "foo" })
  })

  it("rejects an in-flight request on abort, cancels RCP, and observes late native rejection", async () => {
    let rejectNative!: (reason: Error) => void
    const native = new Promise<string>((_resolve, reject) => {
      rejectNative = reject
    })
    mocks.httpRequest.mockReturnValue(native)
    const controller = new AbortController()
    const pending = createHarmonyHostBridge().http!.request({
      method: "DELETE",
      url: "https://example.edu/items/9",
      headers: {},
      signal: controller.signal,
    })
    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: "AbortError" })
    const httpCall = mocks.postCall.mock.calls.find((call) => call[1] === "httpRequest")
    expect(httpCall).toBeDefined()
    await vi.waitFor(() => expect(mocks.httpCancel).toHaveBeenCalledWith(httpCall![0]))
    rejectNative(new Error("late native failure"))
    await Promise.resolve()
  })

  it("does not invoke native HTTP when abortion happens during FormData serialization", async () => {
    const controller = new AbortController()
    const file = new File(["demo"], "demo.txt", { type: "text/plain" })
    const originalArrayBuffer = file.arrayBuffer.bind(file)
    file.arrayBuffer = async () => {
      controller.abort()
      return originalArrayBuffer()
    }
    const form = new FormData()
    form.entries = function* (): FormDataIterator<[string, FormDataEntryValue]> {
      yield ["file", file]
      return undefined
    }

    await expect(
      createHarmonyHostBridge().http!.request({
        method: "PUT",
        url: "https://example.edu/upload",
        headers: {},
        body: form,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(mocks.httpRequest).not.toHaveBeenCalled()
  })
})

describe("app and device", () => {
  it("delegates app and device operations through JSON proxy calls", async () => {
    mocks.getAppInfo.mockResolvedValue(
      JSON.stringify({
        name: "Orahako",
        id: "me.uwen.orahako",
        version: "0.1.0",
        build: "1000000",
      })
    )
    mocks.getDeviceInfo.mockResolvedValue(
      JSON.stringify({ operatingSystem: "harmony", osVersion: "26", model: "Phone" })
    )
    mocks.getLaunchUrl.mockResolvedValue(JSON.stringify({ url: "orahako://exams" }))
    const bridge = createHarmonyHostBridge()

    await expect(bridge.app!.getInfo()).resolves.toMatchObject({ id: "me.uwen.orahako" })
    await expect(bridge.device!.getInfo()).resolves.toMatchObject({ model: "Phone" })
    await expect(bridge.app!.getLaunchUrl()).resolves.toEqual({ url: "orahako://exams" })
    await bridge.app!.exitApp()
    expect(mocks.exitApp).toHaveBeenCalledOnce()
  })
})
