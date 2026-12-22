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
  PLUGIN_API_VERSION,
  registerNativeHostBridge,
  type PluginStorageService,
} from "@orahako/sdk"
import {
  createIndexedDbBlobBackend,
  createLocalStorageAdapter,
  createMemoryBlobBackend,
  createNamespacedBlobStorage,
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
    registerNativeHostBridge(null)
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
      expect(webStorage.data.get("orahako-secure:orahako-plugin:plugin.alpha:token")).toBe(
        "secret-alpha"
      )
      expect(webStorage.data.get("orahako-secure:orahako-plugin:plugin.beta:token")).toBe(
        "secret-beta"
      )

      await alphaStorage.local.removeItem("theme")
      expect(await alphaStorage.local.getItem("theme")).toBeNull()
      expect(await betaStorage.local.getItem("theme")).toBe("amber")
    } finally {
      runtime.dispose()
    }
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

  it("keeps same-key Web local and secure writes isolated via a distinct physical prefix", async () => {
    const webStorage = createMockWebStorage()
    vi.stubGlobal("localStorage", webStorage)

    const scoped = createScopedStorage("plugin.collide")
    await scoped.local.setItem("token", "local-value")
    await scoped.secure.setItem("token", "secure-value")

    expect(await scoped.local.getItem("token")).toBe("local-value")
    expect(await scoped.secure.getItem("token")).toBe("secure-value")
    expect(webStorage.data.get("orahako-plugin:plugin.collide:token")).toBe("local-value")
    expect(webStorage.data.get("orahako-secure:orahako-plugin:plugin.collide:token")).toBe(
      "secure-value"
    )

    await scoped.local.removeItem("token")
    expect(await scoped.local.getItem("token")).toBeNull()
    expect(await scoped.secure.getItem("token")).toBe("secure-value")

    await scoped.secure.removeItem("token")
    expect(await scoped.secure.getItem("token")).toBeNull()
    await scoped.local.setItem("pin", "1234")
    expect(await scoped.local.getItem("pin")).toBe("1234")
  })

  it("delegates secure storage to native.secure-storage@1 on native platforms", async () => {
    const webStorage = createMockWebStorage()
    vi.stubGlobal("localStorage", webStorage)
    registerNativeHostBridge({
      platform: "android",
      isNative: true,
      capabilities: {
        getSupportedAbis: async () => ({ supportedAbis: [] }),
        describe: async () => ({ capabilities: [] }),
        acquire: async () => {
          throw new Error("Not implemented")
        },
        release: async () => ({ released: false }),
        async invoke<T>(options: {
          id: string
          method: string
          payload?: Record<string, unknown>
        }): Promise<T> {
          return (await secureMocks.invokeCapability(
            options.id,
            options.method,
            options.payload
          )) as T
        },
        addEventListener: async () => ({ remove: async () => {} }),
      },
    })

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

  it("rejects blob writes without a declared quota and validates keys", async () => {
    const scoped = createScopedStorage("plugin.undeclared", {
      blobs: createMemoryBlobBackend(),
    })

    await expect(scoped.blobs.put("avatar", new Blob(["x"]))).rejects.toThrow(
      'Plugin "plugin.undeclared" does not declare blobQuotaMB in manifest'
    )
    expect(await scoped.blobs.usage()).toEqual({ usedBytes: 0, quotaBytes: 0, count: 0 })

    const declared = createScopedStorage("plugin.declared", {
      blobs: createMemoryBlobBackend(),
      blobQuotaMB: 1,
    })
    await expect(declared.blobs.put("", new Blob(["x"]))).rejects.toThrow("non-empty")
  })

  it("provides all blob operations when blobQuotaMB is declared", async () => {
    const backend = createMemoryBlobBackend()
    const scoped = createScopedStorage("plugin.media", { blobs: backend, blobQuotaMB: 1 })

    await scoped.blobs.put("images/b.png", new TextEncoder().encode("bbb"), {
      type: "image/png",
      custom: { retained: true },
    })
    await scoped.blobs.put("images/a.png", new Blob(["aa"], { type: "image/png" }))
    await scoped.blobs.put("notes.txt", new TextEncoder().encode("note").buffer)

    expect(await (await scoped.blobs.get("images/b.png"))?.text()).toBe("bbb")
    expect(await scoped.blobs.stat("images/b.png")).toMatchObject({
      key: "images/b.png",
      size: 3,
      type: "image/png",
      custom: { retained: true },
    })
    expect((await scoped.blobs.list("images/")).map((meta) => meta.key)).toEqual([
      "images/a.png",
      "images/b.png",
    ])
    expect(await scoped.blobs.usage()).toEqual({
      usedBytes: 9,
      quotaBytes: 1024 * 1024,
      count: 3,
    })

    await scoped.blobs.delete("images/a.png")
    expect(await scoped.blobs.stat("images/a.png")).toBeNull()
    await scoped.blobs.clear()
    expect(await scoped.blobs.list()).toEqual([])
    expect(await scoped.blobs.usage()).toMatchObject({ usedBytes: 0, count: 0 })
  })

  it("enforces overwrite net-delta quota and serializes concurrent writes", async () => {
    const blobs = createNamespacedBlobStorage("plugin.quota", createMemoryBlobBackend(), 10)
    await blobs.put("avatar", new Blob(["12345678"]))
    await blobs.put("avatar", new Blob(["1234567890"]))
    expect(await blobs.usage()).toEqual({ usedBytes: 10, quotaBytes: 10, count: 1 })
    await expect(blobs.put("extra", new Blob(["x"]))).rejects.toThrow(
      'Plugin "plugin.quota" blob quota exceeded'
    )

    await blobs.clear()
    const results = await Promise.allSettled([
      blobs.put("first", new Blob(["1234567"])),
      blobs.put("second", new Blob(["12345678"])),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1)
    expect((await blobs.usage()).usedBytes).toBeLessThanOrEqual(10)
  })

  it("isolates plugins and supports administrative cleanup and usage queries", async () => {
    const blobs = createMemoryBlobBackend()
    const service = new NamespacedStorageService({ blobs })
    const alpha = createScopedStorage("plugin.alpha", { blobs, blobQuotaMB: 1 })
    const beta = createScopedStorage("plugin.beta", { blobs, blobQuotaMB: 1 })
    await alpha.blobs.put("shared", new Blob(["alpha"]))
    await beta.blobs.put("shared", new Blob(["beta"]))

    expect(await (await alpha.blobs.get("shared"))?.text()).toBe("alpha")
    expect(await (await beta.blobs.get("shared"))?.text()).toBe("beta")
    expect(await service.getPluginBlobUsage("plugin.alpha", 2)).toEqual({
      usedBytes: 5,
      quotaBytes: 2 * 1024 * 1024,
      count: 1,
    })

    await service.clearPluginBlobs("plugin.alpha")
    expect(await alpha.blobs.get("shared")).toBeNull()
    expect(await (await beta.blobs.get("shared"))?.text()).toBe("beta")
  })

  it("uses the memory backend when IndexedDB is unavailable", async () => {
    const backend = createIndexedDbBlobBackend({ factory: undefined })
    const blobs = createNamespacedBlobStorage("plugin.fallback", backend, 4)
    await blobs.put("data", new Blob(["test"]))
    expect(await (await blobs.get("data"))?.text()).toBe("test")
  })
})
