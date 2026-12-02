import type { PluginKeyValueStorage } from "@orahako/sdk"

const settingsKey = "epay-settings"
const cooldownKey = "epay-reminder-cooldowns"
const cooldownMs = 3 * 60 * 60 * 1000

// Migration must distinguish missing keys from blocked reads and failed writes.
export const durableEpayLocal: PluginKeyValueStorage = {
  async getItem(key) {
    return globalThis.localStorage.getItem(key)
  },
  async setItem(key, value) {
    globalThis.localStorage.setItem(key, value)
  },
  async removeItem(key) {
    globalThis.localStorage.removeItem(key)
  },
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function decode(raw: string): Record<string, unknown> {
  try {
    return record(JSON.parse(raw))
  } catch {
    return {}
  }
}

export async function migrateEpaySettings(
  oldLocal: PluginKeyValueStorage,
  local: PluginKeyValueStorage,
  secure: PluginKeyValueStorage | undefined,
  now = Date.now()
): Promise<void> {
  const raw = await oldLocal.getItem(settingsKey)
  if (raw === null) return
  const old = decode(raw)
  if (old.version !== 1) return
  const state = record(old.state)
  if (secure) {
    const saved = await secure.getItem(cooldownKey)
    const checks = new Map(Object.entries(saved === null ? {} : decode(saved)))
    let changed = false
    for (const [username, setting] of Object.entries(record(state.accountSettings))) {
      const time = record(setting).lastCheckedAt
      if (
        !username ||
        typeof time !== "number" ||
        time < 0 ||
        time > now ||
        now - time >= cooldownMs
      )
        continue
      const current = checks.get(username)
      if (typeof current === "number" && current <= now && current >= time) continue
      checks.set(username, time)
      changed = true
    }
    if (changed) await secure.setItem(cooldownKey, JSON.stringify(Object.fromEntries(checks)))
  }
  if ((await local.getItem(settingsKey)) === null) {
    // 1.0.0 reads v1 directly. Later versions upgrade it during hydration.
    const stateToTransfer = { notifyEnabled: state.notifyEnabled === true, accountSettings: {} }
    await local.setItem(settingsKey, JSON.stringify({ version: 1, state: stateToTransfer }))
  }
  await oldLocal.removeItem(settingsKey)
}

function settingsView(raw: string | null, version: number): string | null {
  if (raw === null) return null
  const envelope = decode(raw)
  const state = record(envelope.state)
  if (
    (envelope.version === 1 || envelope.version === 2) &&
    typeof state.notifyEnabled === "boolean"
  ) {
    if (version === 2 || envelope.version === 1) return raw
    return JSON.stringify({
      version,
      state: { notifyEnabled: state.notifyEnabled, accountSettings: {} },
    })
  }
  return disabledSettings(version)
}

function disabledSettings(version: number): string {
  return JSON.stringify({ version, state: { notifyEnabled: false, accountSettings: {} } })
}

// Both reads in the community plugin's parallel hydration must see the same migration.
export function afterEpayMigration(
  storage: PluginKeyValueStorage,
  migrate: () => Promise<void>,
  settingsVersion?: number
): PluginKeyValueStorage {
  return {
    async getItem(key) {
      try {
        await migrate()
        const raw = await storage.getItem(key)
        return settingsVersion !== undefined && key === settingsKey
          ? settingsView(raw, settingsVersion)
          : raw
      } catch (error) {
        // 1.0.1 treats rejected reads as an enabled default. Return a transient
        // same-version opt-out so hydration cannot write over a saved preference.
        if (settingsVersion === undefined || key !== settingsKey) throw error
        return disabledSettings(settingsVersion)
      }
    },
    async setItem(key, value) {
      await migrate()
      return storage.setItem(key, value)
    },
    async removeItem(key) {
      await migrate()
      return storage.removeItem(key)
    },
  }
}
