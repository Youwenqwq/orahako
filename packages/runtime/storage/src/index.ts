import { Capacitor } from "@capacitor/core"
import { afterEpayMigration, durableEpayLocal, migrateEpaySettings } from "./extracted-epay"
import {
  definePlugin,
  PLUGIN_API_VERSION,
  PLUGIN_SERVICE_SCOPE,
  type Context,
  type LocalMediaNativeFs,
  type PluginKeyValueStorage,
  type PluginManifest,
  type PluginStorageService,
  type ScopedPluginService,
} from "@orahako/sdk"
import {
  createLocalStorageAdapter,
  createSecureStorageAdapter,
  type SecureStorageAdapterOptions,
  type WebStorageLike,
} from "./adapters"
import { createCapacitorMediaFs } from "./media-fs"

export {
  createCapacitorMediaFs,
  createLocalStorageAdapter,
  createSecureStorageAdapter,
  type SecureStorageAdapterOptions,
  type WebStorageLike,
}

export interface ScopedStorageAdapters {
  readonly local?: PluginKeyValueStorage
  readonly secure?: PluginKeyValueStorage
  readonly mediaFs?: LocalMediaNativeFs
}

export function formatPluginStorageKey(pluginId: string, key: string): string {
  const normalizedId = pluginId.trim()
  if (!normalizedId) {
    throw new Error("Plugin ID must be a non-empty string for scoped storage")
  }
  return `orahako-plugin:${normalizedId}:${key}`
}

function createNamespacedKeyValueStorage(
  pluginId: string,
  backend: PluginKeyValueStorage
): PluginKeyValueStorage {
  const normalizedId = pluginId.trim()
  if (!normalizedId) {
    throw new Error("Plugin ID must be a non-empty string for scoped storage")
  }
  return {
    getItem: (key: string) => backend.getItem(formatPluginStorageKey(normalizedId, key)),
    setItem: (key: string, value: string) =>
      backend.setItem(formatPluginStorageKey(normalizedId, key), value),
    removeItem: (key: string) => backend.removeItem(formatPluginStorageKey(normalizedId, key)),
  }
}

/**
 * Constructs a `PluginStorageService` strictly namespaced under
 * `orahako-plugin:<pluginId>:<key>` for both `local` and `secure` backends.
 */
export function createScopedStorage(
  pluginId: string,
  adapters?: ScopedStorageAdapters,
  pluginVersion?: string
): PluginStorageService {
  const localBackend =
    adapters?.local ??
    (pluginId === "kindness.epay" ? durableEpayLocal : createLocalStorageAdapter())
  const secureBackend = adapters?.secure ?? createSecureStorageAdapter()
  const mediaFs = adapters?.mediaFs ?? createCapacitorMediaFs()
  const local = createNamespacedKeyValueStorage(pluginId, localBackend)
  const secure = createNamespacedKeyValueStorage(pluginId, secureBackend)
  if (pluginId !== "kindness.epay") return { local, secure, mediaFs }

  const previous = createNamespacedKeyValueStorage("orahako.epay", localBackend)
  let migration: Promise<void> | undefined
  const migrate = () => {
    migration ??= migrateEpaySettings(
      previous,
      local,
      Capacitor.getPlatform() === "android" ? secure : undefined
    ).catch((error: unknown) => {
      migration = undefined
      throw error
    })
    return migration
  }
  return {
    local: afterEpayMigration(
      local,
      migrate,
      pluginVersion === "1.0.0" ? 1 : pluginVersion === "1.0.1" ? 2 : undefined
    ),
    secure: afterEpayMigration(secure, migrate),
    mediaFs,
  }
}

export class NamespacedStorageService implements ScopedPluginService<PluginStorageService> {
  private readonly localBackend: PluginKeyValueStorage
  private readonly epayLocalBackend: PluginKeyValueStorage
  private readonly secureBackend: PluginKeyValueStorage
  private readonly mediaFs: LocalMediaNativeFs

  constructor(adapters?: ScopedStorageAdapters) {
    this.localBackend = adapters?.local ?? createLocalStorageAdapter()
    this.epayLocalBackend = adapters?.local ?? durableEpayLocal
    this.secureBackend = adapters?.secure ?? createSecureStorageAdapter()
    this.mediaFs = adapters?.mediaFs ?? createCapacitorMediaFs()
  }

  [PLUGIN_SERVICE_SCOPE](_ctx: Context, manifest: PluginManifest): PluginStorageService {
    return createScopedStorage(
      manifest.id,
      {
        local: manifest.id === "kindness.epay" ? this.epayLocalBackend : this.localBackend,
        secure: this.secureBackend,
        mediaFs: this.mediaFs,
      },
      manifest.version
    )
  }
}

export const storageRuntimePlugin = definePlugin({
  manifest: {
    id: "orahako.runtime.storage",
    name: "Namespaced storage",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "runtime",
    entry: "index.js",
    provides: ["storage"],
  },
  apply(ctx) {
    ctx.set("storage", new NamespacedStorageService())
  },
})
