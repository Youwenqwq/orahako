import { Capacitor } from "@capacitor/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const secureMocks = vi.hoisted(() => {
  const store = new Map<string, string>()
  async function invokeCapability<T>(
    id: string,
    method: string,
    payload?: Record<string, unknown>
  ): Promise<T> {
    if (id !== "native.secure-storage@1") throw new Error(`Unexpected capability: ${id}`)
    const key = payload?.key as string
    const result =
      method === "getItem"
        ? { value: store.get(key) ?? null }
        : method === "setItem"
          ? (store.set(key, payload?.value as string), {})
          : (store.delete(key), {})
    return result as T
  }
  return { store, invokeCapability: vi.fn(invokeCapability) }
})

import { PluginRuntime } from "@orahako/kernel"
import {
  definePlugin,
  defineStore,
  NATIVE_SECURE_STORAGE_CAPABILITY,
  NativeCompanion,
  PLUGIN_API_VERSION,
  type PluginStorageService,
} from "@orahako/sdk"
import {
  createLocalStorageAdapter,
  createScopedStorage,
  createSecureStorageAdapter,
  formatPluginStorageKey,
  NamespacedStorageService,
  storageRuntimePlugin,
  type WebStorageLike,
} from "../src/index"

function createMockWebStorage(): WebStorageLike & { readonly data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      data.set(key, value)
    },
    removeItem(key: string): void {
      data.delete(key)
    },
  }
}

describe("@orahako/runtime-storage", () => {
  beforeEach(() => {
    secureMocks.store.clear()
    secureMocks.invokeCapability.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("isolates plugin local and secure keys under orahako-plugin:<pluginId>:<key> via storageRuntimePlugin", async () => {
    const webStorage = createMockWebStorage()
    vi.stubGlobal("localStorage", webStorage)

    const runtime = new PluginRuntime()
    let alphaStorage!: PluginStorageService
    let betaStorage!: PluginStorageService

    const alphaPlugin = definePlugin({
      manifest: {
        id: "plugin.alpha",
        name: "Alpha",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        inject: ["storage"],
      },
      inject: ["storage"] as const,
      apply(ctx) {
        alphaStorage = ctx.storage
      },
    })

    const betaPlugin = definePlugin({
      manifest: {
        id: "plugin.beta",
        name: "Beta",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        inject: ["storage"],
      },
      inject: ["storage"] as const,
      apply(ctx) {
        betaStorage = ctx.storage
      },
    })

    try {
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(alphaPlugin, "builtin")
      runtime.register(betaPlugin, "builtin")

      await runtime.startAndWait(storageRuntimePlugin.manifest.id)
      await runtime.startAndWait(alphaPlugin.manifest.id)
      await runtime.startAndWait(betaPlugin.manifest.id)

      await alphaStorage.local.setItem("theme", "mint")
      await betaStorage.local.setItem("theme", "amber")
      await alphaStorage.secure.setItem("token", "secret-alpha")
      await betaStorage.secure.setItem("token", "secret-beta")

      expect(await alphaStorage.local.getItem("theme")).toBe("mint")
      expect(await betaStorage.local.getItem("theme")).toBe("amber")
      expect(await alphaStorage.secure.getItem("token")).toBe("secret-alpha")
      expect(await betaStorage.secure.getItem("token")).toBe("secret-beta")

      expect(webStorage.data.get("orahako-plugin:plugin.alpha:theme")).toBe("mint")
      expect(webStorage.data.get("orahako-plugin:plugin.beta:theme")).toBe("amber")
      expect(webStorage.data.get("orahako-plugin:plugin.alpha:token")).toBe("secret-alpha")
      expect(webStorage.data.get("orahako-plugin:plugin.beta:token")).toBe("secret-beta")

      await alphaStorage.local.removeItem("theme")
      expect(await alphaStorage.local.getItem("theme")).toBeNull()
      expect(await betaStorage.local.getItem("theme")).toBe("amber")
    } finally {
      runtime.dispose()
    }
  })

  it("keeps desktop secure values isolated in Keychain and surfaces access failures", async () => {
    const webStorage = createMockWebStorage()
    vi.stubGlobal("localStorage", webStorage)
    const keychain = new Map<string, string>()
    let locked = false
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:17347" },
      get top(): unknown {
        return this
      },
      webkit: {
        messageHandlers: {
          orahakoNative: {
            async postMessage({
              operation,
              payload,
            }: {
              operation: string
              payload: { name: string; value: string }
            }) {
              if (locked) throw new Error("KEYCHAIN_LOCKED_OR_NO_UI: unlock Keychain")
              if (operation === "storage.get") return { value: keychain.get(payload.name) ?? null }
              if (operation === "storage.set") keychain.set(payload.name, payload.value)
              if (operation === "storage.remove") keychain.delete(payload.name)
              return {}
            },
          },
        },
      },
    })

    const alpha = createScopedStorage("plugin.alpha")
    const beta = createScopedStorage("plugin.beta")
    const legacyKey = formatPluginStorageKey("plugin.alpha", "token")
    webStorage.setItem(legacyKey, "stale-web-value")
    await expect(alpha.secure.getItem("token")).resolves.toBeNull()
    await alpha.secure.setItem("token", "alpha-secret")
    await beta.secure.setItem("token", "beta-secret")
    await alpha.secure.removeItem("token")
    await expect(beta.secure.getItem("token")).resolves.toBe("beta-secret")
    await expect(alpha.secure.getItem("token")).resolves.toBeNull()

    locked = true
    await expect(alpha.secure.getItem("token")).rejects.toThrow("KEYCHAIN_LOCKED_OR_NO_UI")
    await expect(alpha.secure.setItem("token", "do-not-store")).rejects.toThrow(
      "KEYCHAIN_LOCKED_OR_NO_UI"
    )
    expect(webStorage.getItem(legacyKey)).toBe("stale-web-value")
    expect(secureMocks.invokeCapability).not.toHaveBeenCalled()
  })

  it("does not read, write, or delete Web credentials if a macOS window loses its secure bridge", async () => {
    const webStorage = createMockWebStorage()
    vi.stubGlobal("localStorage", webStorage)
    vi.stubGlobal("window", {
      location: { origin: "http://127.0.0.1:17347" },
      get top(): unknown {
        return this
      },
    })
    const key = formatPluginStorageKey("plugin.alpha", "password")
    webStorage.setItem(key, "stale-web-value")
    const { secure } = createScopedStorage("plugin.alpha")
    await expect(secure.getItem("password")).rejects.toThrow("native bridge is unavailable")
    await expect(secure.setItem("password", "do-not-store")).rejects.toThrow(
      "native bridge is unavailable"
    )
    await expect(secure.removeItem("password")).rejects.toThrow("native bridge is unavailable")
    expect(webStorage.getItem(key)).toBe("stale-web-value")
  })

  it("falls back to instance-local memory in non-DOM and quota-exceeded environments without singleton leakage", async () => {
    vi.stubGlobal("localStorage", undefined)

    const serviceA = new NamespacedStorageService()
    const serviceB = new NamespacedStorageService()

    const scopedA = createScopedStorage("plugin.isolated", {
      local: createLocalStorageAdapter(() => undefined),
      secure: createSecureStorageAdapter({
        isNative: () => false,
        webFallback: createLocalStorageAdapter(() => undefined),
      }),
    })
    await scopedA.local.setItem("draft", "hello")
    await scopedA.secure.setItem("pin", "1234")
    expect(await scopedA.local.getItem("draft")).toBe("hello")
    expect(await scopedA.secure.getItem("pin")).toBe("1234")

    // Distinct service instances never share module-level fallback state
    const runtimeA = new PluginRuntime()
    const runtimeB = new PluginRuntime()
    try {
      runtimeA.context.set("storage", serviceA)
      runtimeB.context.set("storage", serviceB)

      let storageInA!: PluginStorageService
      let storageInB!: PluginStorageService

      const probe = definePlugin({
        manifest: {
          id: "plugin.probe",
          name: "Probe",
          version: "1.0.0",
          apiVersion: PLUGIN_API_VERSION,
          kind: "feature",
          entry: "index.js",
          inject: ["storage"],
        },
        inject: ["storage"] as const,
        apply(ctx) {
          storageInA = ctx.storage
        },
      })
      const probeB = definePlugin({
        manifest: probe.manifest,
        inject: ["storage"] as const,
        apply(ctx) {
          storageInB = ctx.storage
        },
      })

      runtimeA.register(probe, "builtin")
      runtimeB.register(probeB, "builtin")
      await runtimeA.startAndWait(probe.manifest.id)
      await runtimeB.startAndWait(probeB.manifest.id)

      await storageInA.local.setItem("shared-name", "only-in-a")
      expect(await storageInA.local.getItem("shared-name")).toBe("only-in-a")
      expect(await storageInB.local.getItem("shared-name")).toBeNull()
    } finally {
      runtimeA.dispose()
      runtimeB.dispose()
    }

    // QuotaExceededError fallback
    const quotaBrokenStorage: WebStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError")
      },
      removeItem: () => {
        throw new Error("SecurityError")
      },
    }
    const resilient = createLocalStorageAdapter(() => quotaBrokenStorage)
    await resilient.setItem("k1", "v1")
    expect(await resilient.getItem("k1")).toBe("v1")
    await resilient.removeItem("k1")
    expect(await resilient.getItem("k1")).toBeNull()
  })

  it("delegates secure storage to native.secure-storage@1 on Capacitor native platforms", async () => {
    const webStorage = createMockWebStorage()
    vi.stubGlobal("localStorage", webStorage)
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true)
    vi.spyOn(NativeCompanion, "invokeCapability").mockImplementation(secureMocks.invokeCapability)

    const scoped = createScopedStorage("orahako.session")
    await scoped.secure.setItem("castgc", "TGT-999")

    expect(secureMocks.invokeCapability).toHaveBeenCalledWith(
      NATIVE_SECURE_STORAGE_CAPABILITY,
      "setItem",
      { key: "orahako-plugin:orahako.session:castgc", value: "TGT-999" }
    )
    expect(webStorage.data.size).toBe(0)
    expect(await scoped.secure.getItem("castgc")).toBe("TGT-999")
    expect(secureMocks.invokeCapability).toHaveBeenCalledWith(
      NATIVE_SECURE_STORAGE_CAPABILITY,
      "getItem",
      { key: "orahako-plugin:orahako.session:castgc" }
    )

    await scoped.secure.removeItem("castgc")
    expect(secureMocks.invokeCapability).toHaveBeenCalledWith(
      NATIVE_SECURE_STORAGE_CAPABILITY,
      "removeItem",
      { key: "orahako-plugin:orahako.session:castgc" }
    )
    expect(await scoped.secure.getItem("castgc")).toBeNull()
  })

  it("validates pluginId and integrates with defineStore persistence", async () => {
    expect(() => formatPluginStorageKey("   ", "key")).toThrow(
      "Plugin ID must be a non-empty string"
    )
    expect(() => createScopedStorage("", {})).toThrow("Plugin ID must be a non-empty string")

    const scoped = createScopedStorage("plugin.counter")
    const counterStore = defineStore({
      init: () => ({ count: 0 }),
      persist: { key: "counter-state", mode: "local", version: 1 },
      actions: {
        increment(ctx) {
          ctx.set((prev) => ({ count: prev.count + 1 }))
        },
      },
    })

    const first = counterStore.create(scoped)
    first.actions.increment()
    await Promise.resolve()
    await Promise.resolve()
    first.dispose()

    const raw = await scoped.local.getItem("counter-state")
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw!)).toEqual({ version: 1, state: { count: 1 } })
  })
})
