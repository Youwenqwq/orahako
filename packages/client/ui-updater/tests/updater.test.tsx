import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const nativeAppMocks = vi.hoisted(() => ({
  getInfo: vi.fn(async () => ({
    build: "100",
    version: "1.0.0",
    id: "me.uwen.orahako",
    name: "Orahako",
  })),
}))

import { PluginRuntime } from "@orahako/kernel"
import { i18nRegistryPlugin, type PluginI18nRegistry } from "@orahako/runtime-i18n"
import {
  ContributionOutlet,
  slotRegistryPlugin,
  type PluginSlotRegistry,
} from "@orahako/runtime-slots"
import { createScopedStorage, storageRuntimePlugin } from "@orahako/runtime-storage"
import {
  definePlugin,
  PLUGIN_API_VERSION,
  registerNativeHostBridge,
  WEB_HOST_BRIDGE,
  type PluginKeyValueStorage,
  type PluginNativeService,
} from "@orahako/sdk"
import {
  ConfiguredUpdateService,
  EMPTY_UPDATE,
  createPwaController,
  getVersionChannel,
  isNewer,
  parsePwaBuildVersion,
  updaterPlugin,
  updaterPreferencesStore,
  type PluginUpdateService,
} from "../src/index"

function memoryStorage(): PluginKeyValueStorage {
  const entries = new Map<string, string>()
  return {
    getItem: async (key) => entries.get(key) ?? null,
    setItem: async (key, value) => {
      entries.set(key, value)
    },
    removeItem: async (key) => {
      entries.delete(key)
    },
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })
}

const WEB_SHA = "a".repeat(64)
const APK_SHA = "b".repeat(64)
const HAP_SHA = "e".repeat(64)

describe("@orahako/ui-updater", () => {
  beforeEach(() => {
    nativeAppMocks.getInfo.mockClear()
    registerNativeHostBridge({
      ...WEB_HOST_BRIDGE,
      isNative: true,
      platform: "android",
      app: {
        getInfo: nativeAppMocks.getInfo,
        getLaunchUrl: async () => undefined,
        onUrlOpen: async () => ({ remove: async () => {} }),
        onBackButton: async () => ({ remove: async () => {} }),
        onStateChange: async () => ({ remove: async () => {} }),
        exitApp: async () => {},
      },
    })
  })

  afterEach(() => {
    registerNativeHostBridge(null)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("derives default channels from build versions and preserves subsequent user choices", async () => {
    expect(getVersionChannel("1.0.0")).toBe("stable")
    expect(getVersionChannel("1.0.0-beta.1")).toBe("beta")
    expect(getVersionChannel("1.0.0-rc.1")).toBe("beta")
    expect(getVersionChannel("1.0.0-alpha.1")).toBe("canary")
    expect(getVersionChannel("1.0.0-canary.1")).toBe("canary")
    expect(getVersionChannel("dev")).toBe("stable")

    const fresh = updaterPreferencesStore.create()
    expect(fresh.source.getSnapshot()).toEqual({ mirror: "", channel: null })
    fresh.dispose()

    const scoped = createScopedStorage("orahako.updater")
    const first = updaterPreferencesStore.create(scoped)
    await vi.waitFor(() => expect(first.hydrated.getSnapshot()).toBe(true))
    expect(first.source.getSnapshot().channel).toBeNull()
    first.actions.setChannel("beta")
    await vi.waitFor(async () => {
      expect(await scoped.local.getItem("preferences")).toContain('"channel":"beta"')
    })
    first.dispose()

    const restored = updaterPreferencesStore.create(scoped)
    await vi.waitFor(() => expect(restored.hydrated.getSnapshot()).toBe(true))
    expect(restored.source.getSnapshot()).toEqual({ mirror: "", channel: "beta" })
    restored.dispose()
  })

  it("persists the resolved default channel and triggers automatic update checks on native", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        canary: {
          webVersion: "1.0.0-canary.2",
          webDownloadUrl: "https://downloads.example.test/canary-2.zip",
          webChecksum: WEB_SHA,
          body: "Canary 2 notes",
        },
      })
    )
    vi.stubGlobal("fetch", fetchMock)
    const entries = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value)
      },
      removeItem: (key: string) => {
        entries.delete(key)
      },
    })
    const nativePlugin = definePlugin({
      manifest: {
        id: "test.native",
        name: "Test Native",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "runtime",
        entry: "index.js",
        provides: ["native"],
      },
      apply(ctx) {
        const native: PluginNativeService = {
          isNative: true,
          platform: "android",
          capabilities: {
            list: () => [],
            has: () => false,
            acquire: async () => async () => {},
            invoke: (async () => undefined) as PluginNativeService["capabilities"]["invoke"],
          },
          onForeground: () => () => {},
          getDeviceInfo: async () => undefined,
          saveImage: async () => ({ uri: "file:///image.png" }),
          requestNotificationPermission: async () => false,
          requestExactAlarmPermission: async () => false,
          requestBatteryOptimizationExemption: async () => false,
        }
        ctx.set("native", native)
      },
    })
    const storage = createScopedStorage("orahako.updater")
    const runtime = new PluginRuntime()
    try {
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(nativePlugin, "builtin")
      runtime.register(updaterPlugin, "builtin", {
        currentVersion: "1.0.0-canary.1",
        manifestUrl: "https://orahako.example.test/api/version",
      })

      for (const id of [
        slotRegistryPlugin.manifest.id,
        i18nRegistryPlugin.manifest.id,
        storageRuntimePlugin.manifest.id,
        nativePlugin.manifest.id,
        updaterPlugin.manifest.id,
      ]) {
        await runtime.startAndWait(id)
      }

      await vi.waitFor(async () => {
        expect(await storage.local.getItem("preferences")).toContain('"channel":"canary"')
        expect(fetchMock).toHaveBeenCalledWith("https://orahako.example.test/api/version")
      })
    } finally {
      runtime.dispose()
    }
  })

  it("reads release manifests, mirrors only allowed origins, enforces cooldowns, and compares channels", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        webVersion: "1.2.0",
        webDownloadUrl: "https://downloads.example.test/bundle.zip",
        webChecksum: WEB_SHA,
        body: "Release notes",
      })
    )
    vi.stubGlobal("fetch", fetchMock)

    let now = 1_000_000
    const otaInvoke = vi.fn(async (_id: string, method: string) => {
      if (method === "download") return { id: "bundle-1", version: "1.2.0" }
      return {}
    })
    const service = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "1.0.0",
      mirrors: [
        { label: "Direct", value: "" },
        { label: "Mirror", value: "https://mirror.example.test/" },
      ],
      mirrorableOrigins: ["https://downloads.example.test"],
      checkCooldownMs: 60_000,
      storage: memoryStorage(),
      native: {
        isNative: false,
        capabilities: {
          list: () => [
            {
              id: "native.ota",
              version: 1,
              methods: ["download", "setNext", "reload", "notifyAppReady", "reset", "current"],
            },
          ],
          has: () => true,
          acquire: async () => async () => {},
          invoke: otaInvoke as PluginNativeService["capabilities"]["invoke"],
        },
      },
      now: () => now,
    })

    expect(service.getMirrors()).toHaveLength(2)
    const mirrored = await service.checkForUpdate({ mirror: "https://mirror.example.test/" })
    expect(fetchMock).toHaveBeenCalledWith("https://orahako.example.test/api/version")
    expect(mirrored).toEqual({
      available: true,
      version: "1.2.0",
      downloadUrl: "https://mirror.example.test/https://downloads.example.test/bundle.zip",
      webChecksum: WEB_SHA,
      body: "Release notes",
      nativePackage: null,
      shellUpdateRequired: false,
      releaseUrl: "",
    })

    await service.downloadAndApply(mirrored)
    expect(otaInvoke).toHaveBeenCalledWith("native.ota", "download", {
      url: "https://mirror.example.test/https://downloads.example.test/bundle.zip",
      version: "1.2.0",
      sha256: WEB_SHA,
    })
    expect(otaInvoke).toHaveBeenCalledWith("native.ota", "setNext", { id: "bundle-1" })

    // Non-mirrorable asset origin stays untouched
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.2.0",
        webDownloadUrl: "https://other.example.test/bundle.zip",
      })
    )
    const nonMirrored = await service.checkForUpdate({ mirror: "https://mirror.example.test/" })
    expect(nonMirrored.downloadUrl).toBe("https://other.example.test/bundle.zip")

    // Cooldown applies to automatic checks only
    await expect(
      service.checkForUpdate({ automatic: true, channel: "stable" })
    ).resolves.toMatchObject({ available: true })
    const callsAfterAuto1 = fetchMock.mock.calls.length

    now += 30_000
    await expect(
      service.checkForUpdate({ automatic: true, channel: "stable" })
    ).resolves.toMatchObject({ available: false })
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterAuto1)

    now += 60_000
    await expect(
      service.checkForUpdate({ automatic: true, channel: "stable" })
    ).resolves.toMatchObject({ available: true })

    // Rate limit 403 throws on manual check, folds to empty on automatic check
    fetchMock.mockResolvedValue(new Response("rate limited", { status: 403 }))
    await expect(service.checkForUpdate()).rejects.toThrow("RATE_LIMIT")
    await expect(
      service.checkForUpdate({ automatic: true, channel: "beta" })
    ).resolves.toMatchObject({
      available: false,
      version: "",
    })

    // Semver channel comparison (stable < beta/rc < canary/alpha)
    expect(isNewer("1.0.0", "1.1.0")).toBe(true)
    expect(isNewer("1.1.0", "1.1.0")).toBe(false)
    expect(isNewer("1.0.0", "1.1.0-beta.1", "stable")).toBe(false)
    expect(isNewer("1.0.0", "1.1.0-beta.1", "beta")).toBe(true)
    expect(isNewer("1.0.0", "1.1.0-rc.1", "beta")).toBe(true)
    expect(isNewer("1.0.0", "1.1.0-alpha.1", "beta")).toBe(false)
    expect(isNewer("1.0.0", "1.1.0-canary.1", "beta")).toBe(false)
    expect(isNewer("1.0.0", "1.1.0-alpha.1", "canary")).toBe(true)
    expect(isNewer("1.0.0", "1.1.0-canary.1", "canary")).toBe(true)
    expect(isNewer("1.0.0", "1.1.0-beta.1", "canary")).toBe(true)

    // Empty manifestUrl returns EMPTY_UPDATE safely
    const unconfigured = new ConfiguredUpdateService({ currentVersion: "1.0.0" })
    await expect(unconfigured.checkForUpdate()).resolves.toMatchObject({ available: false })
  })

  it("respects minApkVersionCode when choosing between Web OTA and APK updates on native", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const service = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "1.0.0",
      native: {
        isNative: true,
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })

    // Installed build is 100; beta Web OTA requires minApkVersionCode 100 -> Web OTA is offered
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.0.0",
        apkVersionCode: 100,
        channels: {
          stable: {
            webVersion: "1.0.0",
            apkVersionCode: 100,
            apkDownloadUrl: "https://downloads.example.test/app-1.0.0.apk",
          },
          beta: {
            webVersion: "1.1.0-rc.1",
            webDownloadUrl: "https://downloads.example.test/dist-1.1.0-rc.1.zip",
            minApkVersionCode: 100,
            body: "Beta OTA",
          },
          canary: {
            webVersion: "1.2.0-canary.1",
            webDownloadUrl: "https://downloads.example.test/dist-1.2.0-canary.1.zip",
            minApkVersionCode: 100,
            body: "Canary OTA",
          },
        },
      })
    )
    await expect(service.checkForUpdate({ channel: "beta" })).resolves.toEqual({
      available: true,
      version: "1.1.0-rc.1",
      downloadUrl: "https://downloads.example.test/dist-1.1.0-rc.1.zip",
      webChecksum: "",
      body: "Beta OTA",
      nativePackage: null,
      shellUpdateRequired: false,
      releaseUrl: "",
    })

    // Canary channel sees canary > beta > stable
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.0.0",
        apkVersionCode: 100,
        channels: {
          stable: {
            webVersion: "1.0.0",
            apkVersionCode: 100,
            apkDownloadUrl: "https://downloads.example.test/app-1.0.0.apk",
          },
          beta: {
            webVersion: "1.1.0-rc.1",
            webDownloadUrl: "https://downloads.example.test/dist-1.1.0-rc.1.zip",
            minApkVersionCode: 100,
            body: "Beta OTA",
          },
          canary: {
            webVersion: "1.2.0-canary.1",
            webDownloadUrl: "https://downloads.example.test/dist-1.2.0-canary.1.zip",
            minApkVersionCode: 100,
            body: "Canary OTA",
          },
        },
      })
    )
    await expect(service.checkForUpdate({ channel: "canary" })).resolves.toEqual({
      available: true,
      version: "1.2.0-canary.1",
      downloadUrl: "https://downloads.example.test/dist-1.2.0-canary.1.zip",
      webChecksum: "",
      body: "Canary OTA",
      nativePackage: null,
      shellUpdateRequired: false,
      releaseUrl: "",
    })

    // Beta Web OTA requires minApkVersionCode 110 > installed build 100 -> falls back to APK update
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.1.0",
        apkVersionCode: 110,
        apkDownloadUrl: "https://downloads.example.test/app-1.1.0.apk",
        apkChecksum: APK_SHA,
        body: "Stable native",
        channels: {
          stable: {
            webVersion: "1.1.0",
            apkVersionCode: 110,
            apkDownloadUrl: "https://downloads.example.test/app-1.1.0.apk",
            body: "Stable native",
          },
          beta: {
            webVersion: "1.2.0-rc.1",
            webDownloadUrl: "https://downloads.example.test/dist-1.2.0-rc.1.zip",
            minApkVersionCode: 110,
            body: "Beta OTA",
          },
        },
      })
    )
    await expect(service.checkForUpdate({ channel: "beta" })).resolves.toEqual({
      available: false,
      version: "1.1.0",
      downloadUrl: "https://downloads.example.test/dist-1.2.0-rc.1.zip",
      webChecksum: "",
      body: "Stable native",
      nativePackage: {
        kind: "apk",
        downloadUrl: "https://downloads.example.test/app-1.1.0.apk",
        checksum: APK_SHA,
      },
      shellUpdateRequired: true,
      releaseUrl: "",
    })
  })

  it("selects the matching ABI split and skips unsupported or incomplete ABI candidates safely", async () => {
    const manifest = {
      webVersion: "1.1.0",
      minApkVersionCode: 110,
      apkVersionCode: 110,
      apkDownloadUrl: "https://downloads.example.test/app-universal.apk",
      apkChecksum: APK_SHA,
      apkVariants: {
        "armeabi-v7a": {
          versionCode: 111,
          downloadUrl: "https://downloads.example.test/app-armeabi-v7a.apk",
          checksum: "c".repeat(64),
        },
        "arm64-v8a": {
          versionCode: 112,
          downloadUrl: "https://downloads.example.test/app-arm64-v8a.apk",
          checksum: "d".repeat(64),
        },
      },
    }
    const fetchMock = vi.fn(async () => jsonResponse(manifest))
    vi.stubGlobal("fetch", fetchMock)

    const check = (getSupportedAbis: () => Promise<readonly string[]>) =>
      new ConfiguredUpdateService({
        manifestUrl: "https://orahako.example.test/api/version",
        currentVersion: "1.0.0",
        getSupportedAbis,
        native: {
          isNative: true,
          capabilities: {} as PluginNativeService["capabilities"],
        },
      }).checkForUpdate()

    await expect(check(async () => ["arm64-v8a", "armeabi-v7a"])).resolves.toMatchObject({
      nativePackage: {
        kind: "apk",
        downloadUrl: "https://downloads.example.test/app-arm64-v8a.apk",
        checksum: "d".repeat(64),
      },
      shellUpdateRequired: true,
    })
    await expect(check(async () => ["armeabi-v7a"])).resolves.toMatchObject({
      nativePackage: {
        kind: "apk",
        downloadUrl: "https://downloads.example.test/app-armeabi-v7a.apk",
        checksum: "c".repeat(64),
      },
      shellUpdateRequired: true,
    })

    // A new Web OTA running in an old shell cannot query ABIs; universal keeps it safe.
    await expect(
      check(async () => {
        throw new Error("unimplemented")
      })
    ).resolves.toMatchObject({
      nativePackage: {
        kind: "apk",
        downloadUrl: "https://downloads.example.test/app-universal.apk",
        checksum: APK_SHA,
      },
      shellUpdateRequired: true,
    })

    await expect(check(async () => ["x86_64"])).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: true,
      nativePackage: null,
    })

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ...manifest,
        apkVariants: {
          ...manifest.apkVariants,
          "arm64-v8a": {
            versionCode: 112,
            downloadUrl: "https://downloads.example.test/app-arm64-v8a.apk",
          },
        },
      })
    )
    await expect(check(async () => ["arm64-v8a"])).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: true,
      nativePackage: null,
    })
  })

  it("offers the next consecutive base release to an installed ABI split", async () => {
    nativeAppMocks.getInfo.mockResolvedValueOnce({
      build: "1102",
      version: "1.0.0",
      id: "me.uwen.orahako",
      name: "Orahako",
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          webVersion: "1.1.0",
          minApkVersionCode: 1110,
          apkVersionCode: 1110,
          apkDownloadUrl: "https://downloads.example.test/next-universal.apk",
          apkChecksum: APK_SHA,
          apkVariants: {
            "armeabi-v7a": {
              versionCode: 1111,
              downloadUrl: "https://downloads.example.test/next-armeabi-v7a.apk",
              checksum: "c".repeat(64),
            },
            "arm64-v8a": {
              versionCode: 1112,
              downloadUrl: "https://downloads.example.test/next-arm64-v8a.apk",
              checksum: "d".repeat(64),
            },
          },
        })
      )
    )
    const service = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "1.0.0",
      getSupportedAbis: async () => ["arm64-v8a", "armeabi-v7a"],
      native: {
        isNative: true,
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })

    await expect(service.checkForUpdate()).resolves.toMatchObject({
      nativePackage: {
        kind: "apk",
        downloadUrl: "https://downloads.example.test/next-arm64-v8a.apk",
        checksum: "d".repeat(64),
      },
      shellUpdateRequired: true,
      releaseUrl: "",
    })
  })

  it("gates Web OTA on HarmonyOS when minHarmonyVersionCode exceeds installed build", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const service = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "1.0.0",
      native: {
        isNative: true,
        platform: "harmony",
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })

    // Installed build is 100 (from mockNativeBridge); minHarmonyVersionCode 100 allows Web OTA
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.1.0",
        webDownloadUrl: "https://downloads.example.test/dist-1.1.0.zip",
        webChecksum: WEB_SHA,
        minHarmonyVersionCode: 100,
        releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v1.1.0",
        body: "Harmony OTA allowed",
      })
    )
    await expect(service.checkForUpdate()).resolves.toEqual({
      available: true,
      version: "1.1.0",
      downloadUrl: "https://downloads.example.test/dist-1.1.0.zip",
      webChecksum: WEB_SHA,
      body: "Harmony OTA allowed",
      nativePackage: null,
      shellUpdateRequired: false,
      releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v1.1.0",
    })

    // minHarmonyVersionCode 101 > installed build 100 -> blocks Web OTA and requests shell reinstall
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.2.0",
        webDownloadUrl: "https://downloads.example.test/dist-1.2.0.zip",
        webChecksum: WEB_SHA,
        minHarmonyVersionCode: 101,
        releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v1.2.0",
        body: "Harmony shell upgrade required",
      })
    )
    await expect(service.checkForUpdate()).resolves.toEqual({
      available: false,
      version: "1.2.0",
      downloadUrl: "https://downloads.example.test/dist-1.2.0.zip",
      webChecksum: WEB_SHA,
      body: "Harmony shell upgrade required",
      nativePackage: null,
      shellUpdateRequired: true,
      releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v1.2.0",
    })

    // Already on latest Web version (1.0.0), but shell build is behind minHarmonyVersionCode 101
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.0.0",
        webDownloadUrl: "https://downloads.example.test/dist-1.0.0.zip",
        webChecksum: WEB_SHA,
        minHarmonyVersionCode: 101,
        releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v1.0.0",
        body: "Harmony shell refresh",
      })
    )
    await expect(service.checkForUpdate()).resolves.toEqual({
      available: false,
      version: "1.0.0",
      downloadUrl: "https://downloads.example.test/dist-1.0.0.zip",
      webChecksum: WEB_SHA,
      body: "Harmony shell refresh",
      nativePackage: null,
      shellUpdateRequired: true,
      releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v1.0.0",
    })
  })

  it("resolves mirrored HarmonyOS packages and falls back when HAP metadata is absent", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const service = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "1.0.0",
      mirrorableOrigins: ["https://downloads.example.test"],
      native: {
        isNative: true,
        platform: "harmony",
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.2.0",
        webDownloadUrl: "https://downloads.example.test/dist-1.2.0.zip",
        webChecksum: WEB_SHA,
        minHarmonyVersionCode: 101,
        hapDownloadUrl: " https://downloads.example.test/app-harmony-unsigned.hap ",
        hapChecksum: HAP_SHA,
      })
    )
    await expect(
      service.checkForUpdate({ mirror: "https://mirror.example.test/" })
    ).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: true,
      nativePackage: {
        kind: "hap",
        downloadUrl:
          "https://mirror.example.test/https://downloads.example.test/app-harmony-unsigned.hap",
        checksum: HAP_SHA,
        fileName: "app-harmony-1.2.0-unsigned.hap",
        mimeType: "openharmony.hap",
      },
    })

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        webVersion: "1.2.0",
        minHarmonyVersionCode: 101,
      })
    )
    await expect(service.checkForUpdate()).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: true,
      nativePackage: null,
    })
  })

  it("downloads and delivers HarmonyOS packages through native file capabilities", async () => {
    let exportSaved = true
    const invoke = vi.fn(async (_id: string, method: string) => {
      if (method === "downloadFile") return { path: "/cache/app-harmony-unsigned.hap" }
      if (method === "exportFile") return { saved: exportSaved }
      return {}
    })
    const service = new ConfiguredUpdateService({
      currentVersion: "1.0.0",
      native: {
        isNative: true,
        platform: "harmony",
        capabilities: {
          list: () => [
            {
              id: "native.files",
              version: 1,
              methods: ["downloadFile", "openFile", "exportFile"],
            },
          ],
          has: () => true,
          acquire: async () => async () => {},
          invoke: invoke as PluginNativeService["capabilities"]["invoke"],
        },
      },
    })
    const info = {
      ...EMPTY_UPDATE,
      nativePackage: {
        kind: "hap" as const,
        downloadUrl: "https://downloads.example.test/app-harmony-unsigned.hap",
        checksum: HAP_SHA,
        fileName: "app-harmony-1.2.0-unsigned.hap",
        mimeType: "openharmony.hap",
      },
    }

    expect(service.getNativePackageActions()).toEqual(["open", "save"])
    await service.downloadNativePackage(info)
    expect(invoke).toHaveBeenCalledWith("native.files", "downloadFile", {
      url: "https://downloads.example.test/app-harmony-unsigned.hap",
      sha256: HAP_SHA,
      fileName: "app-harmony-1.2.0-unsigned.hap",
    })

    await expect(service.deliverNativePackage("open")).resolves.toEqual({ completed: true })
    expect(invoke).toHaveBeenCalledWith("native.files", "openFile", {
      path: "/cache/app-harmony-unsigned.hap",
      mimeType: "openharmony.hap",
    })

    await expect(service.deliverNativePackage("save")).resolves.toEqual({ completed: true })
    expect(invoke).toHaveBeenCalledWith("native.files", "exportFile", {
      path: "/cache/app-harmony-unsigned.hap",
      fileName: "app-harmony-1.2.0-unsigned.hap",
    })

    exportSaved = false
    await expect(service.deliverNativePackage("save")).resolves.toEqual({ completed: false })
  })

  it("hides in-app HarmonyOS delivery when the shell cannot download files", () => {
    const service = new ConfiguredUpdateService({
      currentVersion: "1.0.0",
      native: {
        isNative: true,
        platform: "harmony",
        capabilities: {
          list: () => [{ id: "native.files", version: 1, methods: ["openFile", "exportFile"] }],
          has: () => true,
          acquire: async () => async () => {},
          invoke: (async () => undefined) as PluginNativeService["capabilities"]["invoke"],
        },
      },
    })

    expect(service.getNativePackageActions()).toEqual([])
  })

  it("notifies native.ota@1 on native startup, provides updater service, and contributes overlay/settings/about slots", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          webVersion: "1.3.0",
          apkVersionCode: 120,
          apkDownloadUrl: "https://downloads.example.test/app-1.3.0.apk",
          apkChecksum: APK_SHA,
          body: "## Faster launch",
        })
      )
    )

    const invokeSpy = vi.fn(async (id: string, method: string) => {
      if (id === "native.files" && method === "downloadApk") return { path: "/cache/app-1.3.0.apk" }
      if (id === "native.ota" && method === "download") return { id: "bundle-1", version: "1.3.0" }
      return {}
    })

    const fakeNativePlugin = definePlugin({
      manifest: {
        id: "test.native",
        name: "Fake Native",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "runtime",
        entry: "index.js",
        provides: ["native"],
      },
      apply(ctx) {
        const nativeService: PluginNativeService = {
          isNative: true,
          platform: "android",
          capabilities: {
            list: () => [
              { id: "native.files", version: 1, methods: ["downloadApk", "installApk"] },
              {
                id: "native.ota",
                version: 1,
                methods: ["download", "setNext", "reload", "notifyAppReady", "reset", "current"],
              },
            ],
            has: () => true,
            acquire: async () => async () => {},
            invoke: invokeSpy as PluginNativeService["capabilities"]["invoke"],
          },
          onForeground: () => () => {},
          getDeviceInfo: async () => undefined,
          saveImage: async () => ({ uri: "file:///img.png" }),
          requestNotificationPermission: async () => true,
          requestExactAlarmPermission: async () => true,
          requestBatteryOptimizationExemption: async () => true,
        }
        ctx.set("native", nativeService)
      },
    })

    const runtime = new PluginRuntime()
    try {
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(fakeNativePlugin, "builtin")
      runtime.register(updaterPlugin, "builtin", {
        manifestUrl: "https://orahako.example.test/api/version",
        currentVersion: "1.0.0",
        mirrors: [
          { label: "直连", value: "" },
          { label: "镜像", value: "https://mirror.example.test/" },
        ],
        mirrorableOrigins: ["https://downloads.example.test"],
      })

      for (const id of [
        slotRegistryPlugin.manifest.id,
        i18nRegistryPlugin.manifest.id,
        storageRuntimePlugin.manifest.id,
        fakeNativePlugin.manifest.id,
        updaterPlugin.manifest.id,
      ]) {
        await runtime.startAndWait(id)
      }

      await vi.waitFor(() =>
        expect(invokeSpy).toHaveBeenCalledWith("native.ota", "notifyAppReady", undefined)
      )

      const updater = runtime.context.get("updater") as PluginUpdateService
      expect(updater).toBeDefined()
      await updater.downloadAndApply({
        available: true,
        version: "1.3.0",
        downloadUrl: "https://downloads.example.test/dist.zip",
        webChecksum: WEB_SHA,
        body: "",
        nativePackage: null,
        shellUpdateRequired: false,
        releaseUrl: "",
      })
      expect(invokeSpy).toHaveBeenCalledWith("native.ota", "download", {
        url: "https://downloads.example.test/dist.zip",
        version: "1.3.0",
        sha256: WEB_SHA,
      })
      expect(invokeSpy).toHaveBeenCalledWith("native.ota", "setNext", { id: "bundle-1" })

      await updater.applyAndRestart()
      expect(invokeSpy).toHaveBeenCalledWith("native.ota", "reload", undefined)

      await updater.resetToBuiltin()
      expect(invokeSpy).toHaveBeenCalledWith("native.ota", "reset", undefined)
      const apkInfo = await updater.checkForUpdate()
      expect(apkInfo.nativePackage).toEqual({
        kind: "apk",
        downloadUrl: "https://downloads.example.test/app-1.3.0.apk",
        checksum: APK_SHA,
      })
      expect(apkInfo.version).toBe("1.3.0")
      expect(updater.getNativePackageActions()).toEqual(["install"])

      await updater.downloadNativePackage(apkInfo)
      await expect(updater.deliverNativePackage("install")).resolves.toEqual({ completed: true })
      expect(invokeSpy).toHaveBeenCalledWith("native.files", "downloadApk", {
        url: "https://downloads.example.test/app-1.3.0.apk",
        sha256: APK_SHA,
      })
      expect(invokeSpy).toHaveBeenCalledWith("native.files", "installApk", {
        path: "/cache/app-1.3.0.apk",
      })

      const slots = runtime.context.get("slots") as PluginSlotRegistry
      const i18n = runtime.context.get("i18n") as PluginI18nRegistry
      slots.declare({ name: "shell.overlay", kind: "list" })
      slots.declare({ name: "settings.general", kind: "list" })
      slots.declare({ name: "about.extra", kind: "list" })

      const overlayEntry = slots.select("shell.overlay")[0]!
      const aboutEntry = slots.select("about.extra")[0]!
      expect(overlayEntry).toBeDefined()
      expect(aboutEntry).toBeDefined()
      expect(slots.select("settings.general")).toHaveLength(0)

      const aboutHtml = renderToStaticMarkup(
        <ContributionOutlet entry={aboutEntry} slots={slots} i18n={i18n} />
      )
      expect(aboutHtml).toContain("检查更新")
      expect(aboutHtml).toContain("更新通道")
      expect(aboutHtml).toContain("稳定版")
    } finally {
      runtime.dispose()
    }
  })

  it("tracks PWA update progress, dismissed state, manual recheck, and post-update notification", async () => {
    expect(parsePwaBuildVersion("0.15.0-canary.34-da6b6185-1797215013690")).toBe("0.15.0-canary.34")
    expect(parsePwaBuildVersion("1.2.3-ab12345-1718000000000")).toBe("1.2.3")
    expect(parsePwaBuildVersion(null)).toBeNull()

    const scoped = createScopedStorage("orahako.updater")
    await scoped.local.setItem("pwa-last-seen-version", "0.15.0-canary.33")

    const swListeners = new Map<string, Set<(event: MessageEvent<unknown>) => void>>()
    const makeWorker = (version: string) =>
      ({
        state: "activated",
        postMessage: vi.fn((msg: { type?: string }, ports?: MessagePort[]) => {
          if (msg?.type === "GET_VERSION" && ports?.[0]) {
            ports[0].postMessage({ version })
          }
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as ServiceWorker

    const activeWorker = makeWorker("0.15.0-canary.34-aaaa111-1797215000000")
    const waitingWorker = makeWorker("0.15.0-canary.35-bbbb222-1797216000000")
    const registration = {
      waiting: null as ServiceWorker | null,
      installing: null as ServiceWorker | null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      update: vi.fn().mockResolvedValue(undefined),
    }

    const originalWindow = globalThis.window
    const originalNavigator = globalThis.navigator
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        isSecureContext: true,
        location: { origin: "https://orahako.welain.com" },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        userAgent: "Mozilla/5.0",
        serviceWorker: {
          controller: activeWorker,
          register: vi.fn().mockResolvedValue(registration),
          getRegistration: vi.fn().mockResolvedValue(registration),
          ready: Promise.resolve(registration),
          addEventListener: vi.fn((type: string, fn: (event: MessageEvent<unknown>) => void) => {
            if (!swListeners.has(type)) swListeners.set(type, new Set())
            swListeners.get(type)!.add(fn)
          }),
          removeEventListener: vi.fn((type: string, fn: (event: MessageEvent<unknown>) => void) => {
            swListeners.get(type)?.delete(fn)
          }),
        },
      },
    })

    const onUpdated = vi.fn()
    const pwa = createPwaController({
      storage: scoped.local,
      isNative: () => false,
      currentVersion: "0.15.0-canary.34",
      enableServiceWorker: true,
      onUpdated,
    })

    try {
      pwa.start()
      await new Promise((r) => setTimeout(r, 20))
      expect(onUpdated).toHaveBeenCalledWith("0.15.0-canary.34", "0.15.0-canary.33")
      expect(await scoped.local.getItem("pwa-last-seen-version")).toBe("0.15.0-canary.34")

      // Simulate download progress from a newer installing worker
      for (const listener of swListeners.get("message") ?? []) {
        listener({
          data: {
            type: "PWA_INSTALL_PROGRESS",
            version: "0.15.0-canary.35-bbbb222-1797216000000",
            phase: "downloading",
            loaded: 500,
            total: 1000,
          },
        } as MessageEvent<unknown>)
      }
      await new Promise((r) => setTimeout(r, 20))
      expect(pwa.updateStatus.getSnapshot()).toEqual({
        phase: "downloading",
        version: "0.15.0-canary.35",
        progress: 50,
      })

      // Ignore stale/downgrade progress
      for (const listener of swListeners.get("message") ?? []) {
        listener({
          data: {
            type: "PWA_INSTALL_PROGRESS",
            version: "0.15.0-canary.33-0000000-1797214000000",
            phase: "downloading",
            loaded: 100,
            total: 1000,
          },
        } as MessageEvent<unknown>)
      }
      await new Promise((r) => setTimeout(r, 20))
      expect(pwa.updateStatus.getSnapshot()).toEqual({
        phase: "downloading",
        version: "0.15.0-canary.35",
        progress: 50,
      })

      // Waiting worker becomes available -> dismiss -> force check re-surfaces it
      registration.waiting = waitingWorker
      await pwa.prepareWebUpdate({ force: true })
      expect(pwa.updateStatus.getSnapshot()).toEqual({
        phase: "ready",
        version: "0.15.0-canary.35",
      })

      await pwa.dismissWebUpdate()
      expect(pwa.updateStatus.getSnapshot()).toEqual({ phase: "idle" })
      expect(await scoped.local.getItem("pwa-dismissed-update")).toBe(
        "0.15.0-canary.35-bbbb222-1797216000000"
      )

      // Manual force check ignores dismissed marker and surfaces ready again
      await pwa.prepareWebUpdate({ force: true })
      expect(pwa.updateStatus.getSnapshot()).toEqual({
        phase: "ready",
        version: "0.15.0-canary.35",
      })
    } finally {
      pwa.dispose()
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      })
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: originalNavigator,
      })
    }
  })

  it("registers the PWA service worker when enableServiceWorker is explicitly enabled", async () => {
    const register = vi.fn().mockResolvedValue({
      waiting: null,
      installing: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      update: vi.fn().mockResolvedValue(undefined),
    })

    const originalWindow = globalThis.window
    const originalNavigator = globalThis.navigator
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        isSecureContext: true,
        location: { origin: "https://orahako.welain.com" },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        userAgent: "Mozilla/5.0",
        serviceWorker: {
          controller: null,
          register,
          getRegistration: vi.fn().mockResolvedValue(null),
          ready: Promise.resolve({}),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        },
      },
    })

    const webNativePlugin = definePlugin({
      manifest: {
        id: "test.web-native",
        name: "Test Web Native",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "runtime",
        entry: "index.js",
        provides: ["native"],
      },
      apply(ctx) {
        const nativeService: PluginNativeService = {
          isNative: false,
          platform: "web",
          capabilities: {
            list: () => [],
            has: () => false,
            acquire: async () => async () => {},
            invoke: (async () => undefined) as PluginNativeService["capabilities"]["invoke"],
          },
          onForeground: () => () => {},
          getDeviceInfo: async () => undefined,
          saveImage: async () => ({ uri: "file:///img.png" }),
          requestNotificationPermission: async () => false,
          requestExactAlarmPermission: async () => false,
          requestBatteryOptimizationExemption: async () => false,
        }
        ctx.set("native", nativeService)
      },
    })

    const runtime = new PluginRuntime()
    try {
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(webNativePlugin, "builtin")
      runtime.register(updaterPlugin, "builtin", {
        currentVersion: "0.15.0",
        basePath: "/app",
        enableServiceWorker: true,
      })

      for (const id of [
        slotRegistryPlugin.manifest.id,
        i18nRegistryPlugin.manifest.id,
        storageRuntimePlugin.manifest.id,
        webNativePlugin.manifest.id,
        updaterPlugin.manifest.id,
      ]) {
        await runtime.startAndWait(id)
      }

      expect(register).toHaveBeenCalledWith("/app/sw.js", { updateViaCache: "none" })

      const slots = runtime.context.get("slots") as PluginSlotRegistry
      const i18n = runtime.context.get("i18n") as PluginI18nRegistry
      slots.declare({ name: "about.extra", kind: "list" })
      const aboutEntry = slots.select("about.extra")[0]!
      const aboutHtml = renderToStaticMarkup(
        <ContributionOutlet entry={aboutEntry} slots={slots} i18n={i18n} />
      )
      expect(aboutHtml).toContain("data-pwa-check-update")
      expect(aboutHtml).toContain("检查更新")
    } finally {
      runtime.dispose()
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
      })
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: originalNavigator,
      })
    }
  })

  it("defers notifyAppReady until two animation frames and cancels pending frames on dispose", async () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>()
    let nextRafId = 1
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafCallbacks.set(id, cb)
      return id
    })
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks.delete(id)
    })

    const createInvokeSpy = () =>
      vi.fn<(id: string, method: string, payload?: unknown) => Promise<unknown>>(async () => ({}))
    const startNativeRuntime = async (
      invokeSpy: (id: string, method: string, payload?: unknown) => Promise<unknown>
    ) => {
      const fakeNativePlugin = definePlugin({
        manifest: {
          id: `test.native.${nextRafId}`,
          name: "Fake Native",
          version: "1.0.0",
          apiVersion: PLUGIN_API_VERSION,
          kind: "runtime",
          entry: "index.js",
          provides: ["native"],
        },
        apply(ctx) {
          const nativeService: PluginNativeService = {
            isNative: true,
            platform: "android",
            capabilities: {
              list: () => [],
              has: () => false,
              acquire: async () => async () => {},
              invoke: invokeSpy as PluginNativeService["capabilities"]["invoke"],
            },
            onForeground: () => () => {},
            getDeviceInfo: async () => undefined,
            saveImage: async () => ({ uri: "file:///img.png" }),
            requestNotificationPermission: async () => true,
            requestExactAlarmPermission: async () => true,
            requestBatteryOptimizationExemption: async () => true,
          }
          ctx.set("native", nativeService)
        },
      })
      const runtime = new PluginRuntime()
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(fakeNativePlugin, "builtin")
      runtime.register(updaterPlugin, "builtin", { currentVersion: "1.0.0" })
      for (const id of [
        slotRegistryPlugin.manifest.id,
        i18nRegistryPlugin.manifest.id,
        storageRuntimePlugin.manifest.id,
        fakeNativePlugin.manifest.id,
        updaterPlugin.manifest.id,
      ]) {
        await runtime.startAndWait(id)
      }
      return runtime
    }

    const runPendingRaf = () => {
      const pending = [...rafCallbacks.entries()]
      rafCallbacks.clear()
      for (const [, cb] of pending) cb(performance.now())
    }

    const readySpy = createInvokeSpy()
    const firstRuntime = await startNativeRuntime(readySpy)
    try {
      expect(readySpy).not.toHaveBeenCalled()
      runPendingRaf()
      await Promise.resolve()
      expect(readySpy).not.toHaveBeenCalled()
      runPendingRaf()
      await vi.waitFor(() => expect(readySpy).toHaveBeenCalledTimes(1))
      expect(readySpy).toHaveBeenCalledWith("native.ota", "notifyAppReady", undefined)
    } finally {
      firstRuntime.dispose()
    }

    rafCallbacks.clear()
    const cancelledSpy = createInvokeSpy()
    const secondRuntime = await startNativeRuntime(cancelledSpy)
    expect(rafCallbacks.size).toBe(1)
    secondRuntime.dispose()
    expect(rafCallbacks.size).toBe(0)
    runPendingRaf()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(cancelledSpy).not.toHaveBeenCalledWith("native.ota", "notifyAppReady", undefined)
  })

  it("skips broken APK candidates while keeping valid ones and fails closed on invalid shell build", async () => {
    const brokenBuildInfo = {
      build: "invalid-build",
      version: "1.0.0",
      id: "me.uwen.orahako",
      name: "Orahako",
    }
    nativeAppMocks.getInfo.mockResolvedValueOnce(brokenBuildInfo).mockResolvedValueOnce({
      ...brokenBuildInfo,
      build: "-5",
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          webVersion: "1.1.0",
          webDownloadUrl: "https://downloads.example.test/dist-1.1.0.zip",
          webChecksum: WEB_SHA,
          channels: {
            stable: {
              webVersion: "1.1.0",
              minApkVersionCode: 200,
              apkVersionCode: 120,
              apkDownloadUrl: "https://downloads.example.test/broken.apk",
              apkChecksum: "broken",
            },
            canary: {
              webVersion: "1.2.0-canary.1",
              minApkVersionCode: 999,
              apkVersionCode: 130,
              apkDownloadUrl: "https://downloads.example.test/canary.apk",
              apkChecksum: APK_SHA,
            },
          },
        })
      )
    )

    const service = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "1.0.0",
      getSupportedAbis: async () => ["arm64-v8a"],
      native: {
        isNative: true,
        platform: "android",
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })

    // Installed build is invalid (-1 after validation): Web OTA is never offered (fail-closed),
    // and the broken stable candidate is skipped while the valid canary APK is selected.
    const canaryInfo = await service.checkForUpdate({ channel: "canary" })
    expect(canaryInfo).toMatchObject({
      available: false,
      shellUpdateRequired: true,
      nativePackage: {
        kind: "apk",
        downloadUrl: "https://downloads.example.test/canary.apk",
        checksum: APK_SHA,
      },
    })

    // Second call (-5 build) sees no valid candidate on stable alone -> fail-closed shell fallback.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          webVersion: "1.1.0",
          webDownloadUrl: "https://downloads.example.test/dist-1.1.0.zip",
          webChecksum: WEB_SHA,
          minApkVersionCode: 100,
          apkVersionCode: 120,
          apkChecksum: "broken",
        })
      )
    )
    await expect(service.checkForUpdate({ channel: "stable" })).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: true,
      nativePackage: null,
    })
  })

  it("does not report shellUpdateRequired when Android or Harmony is already on the latest web and shell version", async () => {
    nativeAppMocks.getInfo.mockResolvedValue({
      version: "1.7.0-beta.1",
      build: "10700212",
      id: "me.uwen.orahako",
      name: "Orahako",
    })
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          channels: {
            beta: {
              webVersion: "0.15.0-rc.1",
              webDownloadUrl: "https://downloads.example.test/dist.zip",
              webChecksum: WEB_SHA,
              apkVersionCode: 10700210,
              minApkVersionCode: 10700210,
              apkDownloadUrl: "https://downloads.example.test/universal.apk",
              apkChecksum: APK_SHA,
              apkVariants: {
                "arm64-v8a": {
                  versionCode: 10700212,
                  downloadUrl: "https://downloads.example.test/arm64.apk",
                  checksum: APK_SHA,
                },
              },
              minHarmonyVersionCode: 1000003,
              hapDownloadUrl: "https://downloads.example.test/app.hap",
              hapChecksum: APK_SHA,
              releaseUrl: "https://github.com/Youwenqwq/orahako/releases/tag/v0.15.0-rc.1",
            },
          },
        })
      )
    )

    const androidService = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "0.15.0-rc.1",
      getSupportedAbis: async () => ["arm64-v8a"],
      native: {
        isNative: true,
        platform: "android",
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })
    await expect(androidService.checkForUpdate({ channel: "beta" })).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: false,
      nativePackage: null,
    })

    nativeAppMocks.getInfo.mockResolvedValue({
      version: "0.2.0",
      build: "1000003",
      id: "me.uwen.orahako",
      name: "Orahako",
    })
    const harmonyService = new ConfiguredUpdateService({
      manifestUrl: "https://orahako.example.test/api/version",
      currentVersion: "0.15.0-rc.1",
      native: {
        isNative: true,
        platform: "harmony",
        capabilities: {} as PluginNativeService["capabilities"],
      },
    })
    await expect(harmonyService.checkForUpdate({ channel: "beta" })).resolves.toMatchObject({
      available: false,
      shellUpdateRequired: false,
      nativePackage: null,
    })
  })
})
