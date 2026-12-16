import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import { describe, expect, it, vi } from "vitest"

// Exercise the actual ArkTS control flow with in-memory substitutes for device-only kits.
const source = readFileSync(
  new URL("../../entry/src/main/ets/bridge/capabilities/HapDelivery.ets", import.meta.url),
  "utf8"
)
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
const version = "0.15.0-canary.38"
const name = `app-harmony-${version}-unsigned.hap`
const receiver = { name: "InstallAbility", exported: true, enabled: true }
const bundle = {
  name: "io.github.houzijun3.hapdebuginstaller",
  versionName: "0.1.2",
  versionCode: 10002,
  hapModulesInfo: [{ abilitiesInfo: [receiver] }],
}
const result = {
  resultCode: 0,
  want: {
    parameters: { requestId: "request", bundleName: "me.uwen.orahako", status: "installed" },
  },
}
const digest = "a".repeat(64)
function setup(enabled = true) {
  const checkAccessTokenSync = vi.fn().mockReturnValue(0)
  const canOpenLink = vi.fn().mockReturnValue(false)
  const store = {
    getSync: () => enabled,
    putSync: (_key: string, value: boolean) => {
      enabled = value
    },
    flush: async () => {},
  }
  const getBundleInfo = vi.fn().mockResolvedValue(bundle)
  const startAbilityForResult = vi.fn().mockResolvedValue(result)
  const save = vi.fn().mockResolvedValue("file://saved")
  const asset = { name, digest: `sha256:${digest}`, size: 100 }
  const session = {
    fetch: vi.fn(async () => ({
      statusCode: 200,
      body: Buffer.from(JSON.stringify({ tag_name: `v${version}`, assets: [asset] })),
    })),
    downloadToFile: vi.fn().mockResolvedValue({ statusCode: 200 }),
    close: vi.fn(),
    cancel: vi.fn(),
  }
  const kits: Record<string, unknown> = {
    "@kit.AbilityKit": {
      abilityAccessCtrl: {
        createAtManager: () => ({ checkAccessTokenSync }),
        GrantStatus: { PERMISSION_GRANTED: 0 },
      },
      bundleManager: {
        getBundleInfo,
        canOpenLink,
        BundleFlag: { GET_BUNDLE_INFO_WITH_APPLICATION: 1 },
      },
      wantConstant: { Flags: { FLAG_AUTH_READ_URI_PERMISSION: 1 } },
    },
    "@kit.CoreFileKit": {
      fileIo: {
        accessSync: () => true,
        rmdirSync: vi.fn(),
        mkdirSync: vi.fn(),
        statSync: () => ({ size: 100 }),
      },
      fileUri: { getUriFromPath: (path: string) => `file://${path}` },
      hash: { hash: async () => digest },
    },
    "@kit.BasicServicesKit": { deviceInfo: { sdkApiVersion: 20 } },
    "@kit.ArkTS": {
      util: {
        generateRandomUUID: () => "request",
        TextDecoder: {
          create: () => ({ decodeToString: (bytes: Uint8Array) => Buffer.from(bytes).toString() }),
        },
      },
    },
    "@kit.RemoteCommunicationKit": { rcp: { createSession: () => session, Request: class {} } },
    "../NativeState": { NativeState: { dispatch: vi.fn() } },
    "./FileExporter": { exportFileWithPicker: save },
    "./NativeCapability": {
      requiredString: (payload: Record<string, string>, key: string) => payload[key],
    },
  }
  const api: {
    HapDelivery?: new (
      context: object,
      store: object
    ) => {
      info(): Promise<{ status: string; permission: string; enabled: boolean }>
      setEnabled(enabled: boolean): Promise<{ enabled: boolean }>
      deliver(
        test: boolean,
        payload: { action: string; version?: string }
      ): Promise<{ status: string }>
      dispose(): void
    }
  } = {}
  runInNewContext(outputText, {
    exports: api,
    require: (id: string) => kits[id],
    setTimeout,
    clearTimeout,
  })
  const delivery = new api.HapDelivery!(
    {
      cacheDir: "/cache",
      resourceManager: { getRawFileContentSync: () => Buffer.from(version) },
      applicationInfo: { name: "me.uwen.orahako" },
      startAbilityForResult,
    },
    store
  )
  return {
    delivery,
    checkAccessTokenSync,
    canOpenLink,
    save,
    session,
    startAbilityForResult,
    getBundleInfo,
    asset,
  }
}

describe("Harmony HAP delivery", () => {
  it("checks system grant and consent before querying, and honors revocation", async () => {
    const { delivery, getBundleInfo, checkAccessTokenSync, startAbilityForResult, canOpenLink } =
      setup(false)
    expect(await delivery.info()).toMatchObject({ enabled: false, status: "disabled" })
    expect(getBundleInfo).not.toHaveBeenCalled()
    checkAccessTokenSync.mockReturnValue(-1)
    expect(await delivery.setEnabled(true)).toMatchObject({ permission: "denied" })
    expect(getBundleInfo).not.toHaveBeenCalled()
    expect(canOpenLink).not.toHaveBeenCalled()
    checkAccessTokenSync.mockReturnValue(0)
    expect(await delivery.info()).toMatchObject({ status: "ready" })
    await delivery.setEnabled(false)
    expect(await delivery.deliver(true, { action: "install" })).toMatchObject({
      status: "unavailable",
    })
    expect(startAbilityForResult).not.toHaveBeenCalled()
  })
  it("detects an older helper without requesting its protected ability details", async () => {
    const { delivery, getBundleInfo, canOpenLink } = setup()
    getBundleInfo.mockResolvedValue({ ...bundle, hapModulesInfo: [] })
    expect(await delivery.info()).toMatchObject({ status: "ready", version: bundle.versionName })
    expect(getBundleInfo).toHaveBeenCalledExactlyOnceWith(bundle.name, 1)
    expect(canOpenLink).not.toHaveBeenCalled()
  })
  it("handles 201 with a dedicated link and delivers only to the fixed bundle", async () => {
    const { delivery, getBundleInfo, canOpenLink, startAbilityForResult } = setup()
    getBundleInfo.mockRejectedValue({ code: 201 })
    expect(await delivery.info()).toMatchObject({
      status: "denied",
      diagnostic: "getBundleInfo: 201",
      permission: "unknown",
    })
    expect(await delivery.deliver(true, { action: "install" })).toMatchObject({
      status: "unavailable",
    })
    expect(startAbilityForResult).not.toHaveBeenCalled()
    canOpenLink.mockImplementation((link: string) => link === "hapdebuginstaller://fileopen")
    expect(await delivery.info()).toMatchObject({ status: "ready", version: "", diagnostic: "" })
    expect(await delivery.deliver(true, { action: "install" })).toMatchObject({
      status: "installed",
    })
    expect(startAbilityForResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        bundleName: bundle.name,
        uri: expect.stringMatching(/^file:.*\.hap$/),
      })
    )
  })
  it("stops if the dedicated link disappears during download or the query fails", async () => {
    const { delivery, getBundleInfo, canOpenLink, startAbilityForResult } = setup()
    getBundleInfo.mockRejectedValue({ code: 201 })
    canOpenLink
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false)
      .mockImplementation(() => {
        throw { code: 17700056 }
      })
    expect(await delivery.deliver(true, { action: "install" })).toMatchObject({
      status: "unavailable",
    })
    expect(await delivery.info()).toMatchObject({
      status: "unknown",
      diagnostic: "canOpenLink: 17700056",
    })
    expect(startAbilityForResult).not.toHaveBeenCalled()
  })
  it.each([{ name: "another.app" }, { versionCode: 0 }, { appInfo: { enabled: false } }])(
    "rejects invalid or disabled packages %j",
    async (change) => {
      const { delivery, getBundleInfo, canOpenLink, startAbilityForResult } = setup()
      getBundleInfo.mockResolvedValue({ ...bundle, ...change })
      canOpenLink.mockReturnValue(true)
      expect(await delivery.deliver(true, { action: "install" })).toMatchObject({
        status: "unavailable",
      })
      expect(canOpenLink).not.toHaveBeenCalled()
      expect(startAbilityForResult).not.toHaveBeenCalled()
    }
  )
  it("stops a pending handoff if consent changes during download", async () => {
    const { delivery, session, startAbilityForResult } = setup()
    session.downloadToFile.mockImplementation(async () => {
      await delivery.setEnabled(false)
      return { statusCode: 200 }
    })
    expect(await delivery.deliver(true, { action: "install" })).toMatchObject({
      status: "unavailable",
    })
    expect(startAbilityForResult).not.toHaveBeenCalled()
  })
  it("only downloads the bundled release for explicit tests and grants one receiver read access", async () => {
    const { delivery, session, startAbilityForResult } = setup()
    await expect(delivery.deliver(false, { action: "save", version })).resolves.toMatchObject({
      status: "noUpdate",
    })
    expect(session.fetch).not.toHaveBeenCalled()
    await expect(
      delivery.deliver(true, { action: "install", version: "1.2.3" })
    ).resolves.toMatchObject({ status: "installed" })
    expect(session.downloadToFile).toHaveBeenCalledWith(
      `https://github.com/Youwenqwq/orahako/releases/download/v${version}/${name}`,
      { kind: "file", file: `/cache/orahako_hap/${name}` }
    )
    expect(startAbilityForResult).toHaveBeenCalledExactlyOnceWith({
      bundleName: bundle.name,
      action: "ohos.want.action.viewData",
      entities: ["entity.system.default"],
      uri: `file:///cache/orahako_hap/${name}`,
      flags: 1,
      type: "openharmony.hap",
      parameters: { requestId: "request" },
    })
  })
  it("keeps the verified HAP for saving if the system rejects the scoped file open", async () => {
    const { delivery, startAbilityForResult, session, save } = setup()
    startAbilityForResult.mockRejectedValueOnce({ code: 16000018 })
    await expect(delivery.deliver(true, { action: "install" })).resolves.toMatchObject({
      status: "launchFailed",
      message: "16000018",
    })
    expect(startAbilityForResult).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
    await expect(delivery.deliver(true, { action: "save" })).resolves.toMatchObject({
      status: "saved",
    })
    expect(save).toHaveBeenCalledWith(expect.anything(), `/cache/orahako_hap/${name}`, name, true)
    expect(session.downloadToFile).toHaveBeenCalledTimes(1)
  })
  it.each([{ enabled: false }, { exported: false }])(
    "rejects an unusable receiver %j",
    async (change) => {
      const { delivery, getBundleInfo, startAbilityForResult, session } = setup()
      getBundleInfo.mockResolvedValue({
        ...bundle,
        hapModulesInfo: [{ abilitiesInfo: [{ ...receiver, ...change }] }],
      })
      await expect(delivery.deliver(true, { action: "install" })).resolves.toMatchObject({
        status: "unavailable",
      })
      expect(session.fetch).not.toHaveBeenCalled()
      expect(startAbilityForResult).not.toHaveBeenCalled()
    }
  )
  it("rechecks after download and reuses the verified HAP when the installer disappears", async () => {
    const { delivery, getBundleInfo, startAbilityForResult, session, save } = setup()
    getBundleInfo.mockResolvedValueOnce(bundle).mockRejectedValue({ code: 17700001 })
    await expect(delivery.deliver(true, { action: "install" })).resolves.toMatchObject({
      status: "unavailable",
    })
    expect(startAbilityForResult).not.toHaveBeenCalled()
    save.mockResolvedValueOnce("")
    await expect(delivery.deliver(true, { action: "save" })).resolves.toMatchObject({
      status: "cancelled",
    })
    await expect(delivery.deliver(true, { action: "save" })).resolves.toMatchObject({
      status: "saved",
    })
    expect(session.downloadToFile).toHaveBeenCalledTimes(1)
  })
  it.each([
    ["name", "dist.zip", "missingAsset"],
    ["name", "other.hap", "missingAsset"],
    ["digest", `sha256:${"b".repeat(64)}`, "invalidAsset"],
  ])("refuses a mismatched asset %s", async (key, value, status) => {
    const { delivery, asset, startAbilityForResult } = setup()
    Object.assign(asset, { [key]: value })
    await expect(delivery.deliver(true, { action: "install" })).resolves.toMatchObject({ status })
    expect(startAbilityForResult).not.toHaveBeenCalled()
  })
  it.each([{ requestId: "other" }, { bundleName: "other" }, { status: "cancelled" }])(
    "does not report mismatched success %j",
    async (change) => {
      const { delivery, startAbilityForResult } = setup()
      startAbilityForResult.mockResolvedValue({
        resultCode: 0,
        want: { parameters: { ...result.want.parameters, ...change } },
      })
      await expect(delivery.deliver(true, { action: "install" })).resolves.toMatchObject({
        status: "unconfirmed",
      })
    }
  )
})
