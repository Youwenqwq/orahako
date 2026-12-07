import {
  definePlugin,
  isMacOSApp,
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
  adapters?: ScopedStorageAdapters
): PluginStorageService {
  const localBackend = adapters?.local ?? createLocalStorageAdapter()
  const secureBackend = adapters?.secure ?? createSecureStorageAdapter()
  const mediaFs = adapters?.mediaFs ?? defaultMediaFs()
  return {
    local: createNamespacedKeyValueStorage(pluginId, localBackend),
    secure: createNamespacedKeyValueStorage(pluginId, secureBackend),
    ...(mediaFs ? { mediaFs } : {}),
  }
}

function defaultMediaFs(): LocalMediaNativeFs | undefined {
  // Use the SDK's IndexedDB media store on macOS, not Capacitor Filesystem.
  return isMacOSApp() ? undefined : createCapacitorMediaFs()
}

export class NamespacedStorageService implements ScopedPluginService<PluginStorageService> {
  private readonly localBackend: PluginKeyValueStorage
  private readonly secureBackend: PluginKeyValueStorage
  private readonly mediaFs: LocalMediaNativeFs | undefined

  constructor(adapters?: ScopedStorageAdapters) {
    this.localBackend = adapters?.local ?? createLocalStorageAdapter()
    this.secureBackend = adapters?.secure ?? createSecureStorageAdapter()
    this.mediaFs = adapters?.mediaFs ?? defaultMediaFs()
  }

  [PLUGIN_SERVICE_SCOPE](_ctx: Context, manifest: PluginManifest): PluginStorageService {
    return createScopedStorage(manifest.id, {
      local: this.localBackend,
      secure: this.secureBackend,
      ...(this.mediaFs ? { mediaFs: this.mediaFs } : {}),
    })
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
