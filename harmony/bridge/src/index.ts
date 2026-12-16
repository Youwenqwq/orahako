import type {
  NativeBridgeListenerHandle,
  NativeCapabilityDescriptor,
  NativeCapabilityEvent,
  NativeCapabilityLease,
  NativeHostAppInfo,
  NativeHostBridge,
  NativeHostDeviceInfo,
  NativeHostHttpRequest,
  NativeHostHttpResponse,
} from "@orahako/sdk"

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8"
const DEFAULT_ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en;q=0.8"
const MAX_PENDING_CALLS = 256
const NATIVE_CALL_TIMEOUT_MS = 120_000
const BRIDGE_TOKEN_PLACEHOLDER = ["__ORAHAKO_HARMONY", "BRIDGE_TOKEN__"].join("_")
const injectedBridgeToken = "__ORAHAKO_HARMONY_BRIDGE_TOKEN__"
const isTestEnvironment =
  typeof process !== "undefined" &&
  (process.env.NODE_ENV === "test" || process.env.VITEST === "true")
const HARMONY_BRIDGE_TOKEN =
  injectedBridgeToken === BRIDGE_TOKEN_PLACEHOLDER && isTestEnvironment ? "" : injectedBridgeToken

type HarmonyFormDataEntry =
  | { readonly type: "string"; readonly key: string; readonly value: string }
  | {
      readonly type: "base64File"
      readonly key: string
      readonly value: string
      readonly fileName: string
      readonly contentType: string
    }

interface HarmonyHttpRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  readonly formData?: readonly HarmonyFormDataEntry[]
  readonly responseType: "text" | "json" | "arraybuffer" | "blob"
  readonly connectTimeout: number
  readonly readTimeout: number
  readonly followRedirects: boolean
}

interface HarmonyHttpResponse {
  readonly status: number
  readonly url?: string
  readonly headers?: Readonly<Record<string, unknown>>
  readonly data: unknown
  readonly isBase64?: boolean
}

interface HarmonyRawBridge {
  postCall(callId: number, method: string, payloadJson: string, token: string): void
}

interface PendingCall {
  readonly resolve: (value: string) => void
  readonly reject: (reason: Error) => void
  readonly timeout: ReturnType<typeof setTimeout>
}

interface RawCall {
  readonly callId: number
  readonly promise: Promise<string>
}

let nextCallId = (Date.now() % 1_000_000) * 100_000 + Math.floor(Math.random() * 90_000) + 10_000
const pendingCalls = new Map<number, PendingCall>()

function resolveCall(callId: number, ok: boolean, payload: string): void {
  const pending = pendingCalls.get(callId)
  if (!pending) return
  pendingCalls.delete(callId)
  clearTimeout(pending.timeout)
  if (ok) {
    pending.resolve(payload)
  } else {
    pending.reject(new Error(payload || "HarmonyOS native call failed"))
  }
}
Reflect.set(globalThis, "__ORAHAKO_HARMONY_RESOLVE__", resolveCall)

function rejectPendingCall(callId: number, error: Error): void {
  const pending = pendingCalls.get(callId)
  if (!pending) return
  pendingCalls.delete(callId)
  clearTimeout(pending.timeout)
  pending.reject(error)
}

function startRawCall(
  method: string,
  payloadJson = "{}",
  timeoutMs = NATIVE_CALL_TIMEOUT_MS
): RawCall {
  if (pendingCalls.size >= MAX_PENDING_CALLS) {
    return {
      callId: 0,
      promise: Promise.reject(
        new Error(`Too many pending HarmonyOS native calls (maximum ${MAX_PENDING_CALLS})`)
      ),
    }
  }
  const raw = getRawBridge()
  const callId = ++nextCallId
  const promise = new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => {
      rejectPendingCall(callId, new Error(`HarmonyOS native call timed out: ${method}`))
    }, timeoutMs)
    pendingCalls.set(callId, { resolve, reject, timeout })
    try {
      raw.postCall(callId, method, payloadJson, HARMONY_BRIDGE_TOKEN)
    } catch (error) {
      rejectPendingCall(callId, error instanceof Error ? error : new Error(String(error)))
    }
  })
  return { callId, promise }
}

function invokeRaw(method: string, payloadJson = "{}", timeoutMs?: number): Promise<string> {
  return startRawCall(method, payloadJson, timeoutMs).promise
}

function createAbortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError")
}

function abortHttpCall(callId: number): void {
  if (callId <= 0 || !pendingCalls.has(callId)) return
  rejectPendingCall(callId, createAbortError())
  void invokeRaw("httpCancel", JSON.stringify({ callId })).catch(() => {})
}

interface HarmonyEventMap {
  capabilityEvent: NativeCapabilityEvent
  appUrlOpen: { readonly url: string }
  backButton: { readonly canGoBack: boolean }
  appStateChange: { readonly isActive: boolean }
}

type HarmonyEventName = keyof HarmonyEventMap
type HarmonyDispatch = (eventName: HarmonyEventName, payloadJson: string) => void

function getRawBridge(): HarmonyRawBridge {
  const value: unknown = Reflect.get(globalThis, "__ORAHAKO_HARMONY_RAW__")
  if ((typeof value !== "object" && typeof value !== "function") || value === null) {
    throw new Error("HarmonyOS native bridge is not available")
  }
  return value as HarmonyRawBridge
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}

function defaultUserAgent(): string {
  return typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
    ? navigator.userAgent
    : ""
}

function hasHeader(headers: Readonly<Record<string, string>>, name: string): boolean {
  const lower = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

async function serializeFormData(form: FormData): Promise<HarmonyFormDataEntry[]> {
  const entries: HarmonyFormDataEntry[] = []
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") {
      entries.push({ type: "string", key, value })
    } else {
      const bytes = new Uint8Array(await value.arrayBuffer())
      const fileName =
        "name" in value && typeof value.name === "string" && value.name.length > 0
          ? value.name
          : "file"
      entries.push({
        type: "base64File",
        key,
        value: bytesToBase64(bytes),
        fileName,
        contentType: value.type || "application/octet-stream",
      })
    }
  }
  return entries
}

/** Rejects on abort, notifies the native transport, and observes late native settlement. */
function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbort?: () => void
): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const cleanup = (): void => signal.removeEventListener("abort", handleAbort)
    const handleAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        onAbort?.()
      } catch {
        // Abort must still reject with AbortError if native cancellation fails.
      }
      reject(createAbortError())
    }
    if (signal.aborted) {
      handleAbort()
      return
    }
    signal.addEventListener("abort", handleAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

function decodeResponseData(response: HarmonyHttpResponse, request: HarmonyHttpRequest): unknown {
  if (response.isBase64 && typeof response.data === "string") {
    return response.data
  }
  if (request.responseType === "json" && typeof response.data === "string") {
    try {
      return JSON.parse(response.data) as unknown
    } catch {
      return response.data
    }
  }
  return response.data
}

async function request(req: NativeHostHttpRequest): Promise<NativeHostHttpResponse> {
  if (req.signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError")
  }
  const allowsBody = req.method !== "GET" && req.method !== "HEAD"
  const requestBody = allowsBody ? req.body : undefined
  const isFormData = typeof FormData !== "undefined" && requestBody instanceof FormData
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (isFormData && key.toLowerCase() === "content-type") continue
    headers[key] = value
  }
  if (isFormData) headers["Content-Type"] = "multipart/form-data"
  if (!hasHeader(headers, "User-Agent")) {
    const userAgent = defaultUserAgent()
    if (userAgent) headers["User-Agent"] = userAgent
  }
  if (!hasHeader(headers, "Accept")) headers["Accept"] = DEFAULT_ACCEPT
  if (!hasHeader(headers, "Accept-Language")) {
    headers["Accept-Language"] = DEFAULT_ACCEPT_LANGUAGE
  }

  const nativeRequest: HarmonyHttpRequest = {
    method: req.method,
    url: req.url,
    headers,
    responseType: req.responseType ?? "text",
    connectTimeout: req.connectTimeout ?? DEFAULT_TIMEOUT_MS,
    readTimeout: req.readTimeout ?? DEFAULT_TIMEOUT_MS,
    followRedirects: req.followRedirects !== false,
    ...(isFormData
      ? { formData: await serializeFormData(requestBody) }
      : typeof requestBody === "string"
        ? { body: requestBody }
        : {}),
  }
  if (req.signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError")
  }

  const nativeCall = startRawCall("httpRequest", JSON.stringify(nativeRequest))
  const response = await raceWithAbort(
    nativeCall.promise.then((raw) => {
      const parsed = parseJson<HarmonyHttpResponse>(raw)
      const normalizedHeaders: Record<string, string> = {}
      for (const [key, rawValue] of Object.entries(parsed.headers ?? {})) {
        if (Array.isArray(rawValue)) {
          normalizedHeaders[key.toLowerCase()] = rawValue
            .filter((item): item is string => typeof item === "string")
            .join(", ")
        } else if (typeof rawValue === "string") {
          normalizedHeaders[key.toLowerCase()] = rawValue
        } else if (typeof rawValue === "number") {
          normalizedHeaders[key.toLowerCase()] = String(rawValue)
        }
      }
      return { ...parsed, headers: normalizedHeaders }
    }),
    req.signal,
    () => abortHttpCall(nativeCall.callId)
  )
  return {
    status: response.status,
    url: response.url || req.url,
    headers: response.headers ?? {},
    data: decodeResponseData(response, nativeRequest),
  }
}

const listeners: { [K in HarmonyEventName]: Set<(event: HarmonyEventMap[K]) => void> } = {
  capabilityEvent: new Set(),
  appUrlOpen: new Set(),
  backButton: new Set(),
  appStateChange: new Set(),
}

const dispatch: HarmonyDispatch = (eventName, payloadJson) => {
  const payload = parseJson<HarmonyEventMap[HarmonyEventName]>(payloadJson)
  for (const listener of listeners[eventName] as Set<
    (event: HarmonyEventMap[HarmonyEventName]) => void
  >) {
    listener(payload)
  }
}
Reflect.set(globalThis, "__ORAHAKO_HARMONY_DISPATCH__", dispatch)

function addEventListener<K extends HarmonyEventName>(
  eventName: K,
  listener: (event: HarmonyEventMap[K]) => void
): Promise<NativeBridgeListenerHandle> {
  const eventListeners = listeners[eventName]
  eventListeners.add(listener)
  return Promise.resolve({
    remove: async () => {
      eventListeners.delete(listener)
    },
  })
}

/** Creates the HarmonyOS host adapter; raw-proxy lookup remains lazy after document start. */
export function createHarmonyHostBridge(): NativeHostBridge {
  return {
    platform: "harmony",
    isNative: true,
    platformLabel: "HarmonyOS",
    capabilities: {
      getSupportedAbis: async () =>
        parseJson<{ supportedAbis: string[] }>(await invokeRaw("getSupportedAbis")),
      describe: async () =>
        parseJson<{ capabilities: NativeCapabilityDescriptor[] }>(
          await invokeRaw("capabilitiesDescribe")
        ),
      acquire: async ({ id }) =>
        parseJson<NativeCapabilityLease>(
          await invokeRaw("capabilitiesAcquire", JSON.stringify({ id }))
        ),
      release: async ({ token }) =>
        parseJson<{ released: boolean }>(
          await invokeRaw("capabilitiesRelease", JSON.stringify({ token }))
        ),
      invoke: async <T = Record<string, unknown>>(options: {
        id: string
        method: string
        payload?: Record<string, unknown>
      }): Promise<T> =>
        parseJson<T>(
          await invokeRaw(
            "capabilitiesInvoke",
            JSON.stringify({
              id: options.id,
              method: options.method,
              payload: options.payload ?? {},
            }),
            // Includes download, signing and the user confirmation window.
            (options.id === "native.ota" || options.id === "native.ota@1") &&
              ["testHarmonyInstaller", "installHarmonyUpdate"].includes(options.method)
              ? 480_000
              : NATIVE_CALL_TIMEOUT_MS
          )
        ),
      addEventListener: (listener) => addEventListener("capabilityEvent", listener),
    },
    http: { request },
    app: {
      getInfo: async () => parseJson<NativeHostAppInfo>(await invokeRaw("getAppInfo")),
      getLaunchUrl: async () =>
        parseJson<{ readonly url?: string }>(await invokeRaw("getLaunchUrl")),
      onUrlOpen: (listener) => addEventListener("appUrlOpen", listener),
      onBackButton: (listener) => addEventListener("backButton", listener),
      onStateChange: (listener) => addEventListener("appStateChange", listener),
      exitApp: async () => {
        await invokeRaw("exitApp")
      },
    },
    device: {
      getInfo: async () => parseJson<NativeHostDeviceInfo>(await invokeRaw("getDeviceInfo")),
    },
  }
}
