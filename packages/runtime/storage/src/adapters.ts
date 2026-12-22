import {
  isNativeHost,
  NATIVE_SECURE_STORAGE_CAPABILITY,
  NativeCompanion,
  type PluginKeyValueStorage,
} from "@orahako/sdk"

export interface WebStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultResolveWebStorage(): WebStorageLike | undefined {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : undefined
  } catch {
    return undefined
  }
}

/**
 * Creates a `PluginKeyValueStorage` backed by Web `localStorage` with an
 * instance-scoped in-memory fallback when DOM storage is absent or throws
 * quota / security errors.
 */
export function createLocalStorageAdapter(
  resolveWebStorage: () => WebStorageLike | undefined = defaultResolveWebStorage
): PluginKeyValueStorage {
  const fallback = new Map<string, string>()

  return {
    async getItem(key: string): Promise<string | null> {
      if (fallback.has(key)) {
        return fallback.get(key) ?? null
      }
      const store = resolveWebStorage()
      if (!store) return null
      try {
        return store.getItem(key)
      } catch {
        return null
      }
    },

    async setItem(key: string, value: string): Promise<void> {
      const store = resolveWebStorage()
      if (!store) {
        fallback.set(key, value)
        return
      }
      try {
        store.setItem(key, value)
        fallback.delete(key)
      } catch {
        fallback.set(key, value)
      }
    },

    async removeItem(key: string): Promise<void> {
      fallback.delete(key)
      const store = resolveWebStorage()
      if (!store) return
      try {
        store.removeItem(key)
      } catch {
        // Ignore SecurityError / unavailable DOM storage during removal.
      }
    },
  }
}

export interface SecureStorageAdapterOptions {
  readonly isNative?: () => boolean
  readonly nativeBackend?: PluginKeyValueStorage
  readonly webFallback?: PluginKeyValueStorage
}

/** Physical key prefix separating Web-fallback secure entries from `local` entries. */
export const WEB_SECURE_STORAGE_KEY_PREFIX = "orahako-secure:"

function withKeyPrefix(backend: PluginKeyValueStorage, prefix: string): PluginKeyValueStorage {
  return {
    getItem: (key) => backend.getItem(`${prefix}${key}`),
    setItem: (key, value) => backend.setItem(`${prefix}${key}`, value),
    removeItem: (key) => backend.removeItem(`${prefix}${key}`),
  }
}

function createNativeSecureBackend(): PluginKeyValueStorage {
  return {
    async getItem(key: string): Promise<string | null> {
      const result = await NativeCompanion.invokeCapability<{ value: string | null }>(
        NATIVE_SECURE_STORAGE_CAPABILITY,
        "getItem",
        { key }
      )
      return result.value ?? null
    },
    async setItem(key: string, value: string): Promise<void> {
      await NativeCompanion.invokeCapability(NATIVE_SECURE_STORAGE_CAPABILITY, "setItem", {
        key,
        value,
      })
    },
    async removeItem(key: string): Promise<void> {
      await NativeCompanion.invokeCapability(NATIVE_SECURE_STORAGE_CAPABILITY, "removeItem", {
        key,
      })
    },
  }
}

/**
 * Creates a `PluginKeyValueStorage` backed by native secure storage on native
 * platforms and a safe `localStorage` fallback on Web. The Web fallback keys
 * are prefixed with `orahako-secure:` so they never collide with `local`
 * entries sharing the same namespaced key; native keys are left unchanged.
 */
export function createSecureStorageAdapter(
  options: SecureStorageAdapterOptions = {}
): PluginKeyValueStorage {
  const checkNative = options.isNative ?? isNativeHost
  const nativeBackend = options.nativeBackend ?? createNativeSecureBackend()
  const webFallback = withKeyPrefix(
    options.webFallback ?? createLocalStorageAdapter(),
    WEB_SECURE_STORAGE_KEY_PREFIX
  )

  return {
    getItem(key: string): Promise<string | null> {
      return checkNative() ? nativeBackend.getItem(key) : webFallback.getItem(key)
    },
    setItem(key: string, value: string): Promise<void> {
      return checkNative() ? nativeBackend.setItem(key, value) : webFallback.setItem(key, value)
    },
    removeItem(key: string): Promise<void> {
      return checkNative() ? nativeBackend.removeItem(key) : webFallback.removeItem(key)
    },
  }
}
