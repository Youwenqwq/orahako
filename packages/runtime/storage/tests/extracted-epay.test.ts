import type { PluginKeyValueStorage } from "@orahako/sdk"
import { expect, it } from "vitest"
import { afterEpayMigration, migrateEpaySettings } from "../src/extracted-epay"

const now = 20_000_000
const settings = "epay-settings"
const cooldowns = "epay-reminder-cooldowns"

function store(initial: Record<string, string> = {}): PluginKeyValueStorage {
  const values = new Map(Object.entries(initial))
  return {
    async getItem(key) {
      return values.get(key) ?? null
    },
    async setItem(key, value) {
      values.set(key, value)
    },
    async removeItem(key) {
      values.delete(key)
    },
  }
}

function legacy() {
  const state = {
    notifyEnabled: false,
    accountSettings: {
      recent: { lastCheckedAt: now - 10 },
      expired: { lastCheckedAt: 1 },
      other: { lastCheckedAt: now - 3 },
    },
  }
  return store({ [settings]: JSON.stringify({ version: 1, state }) })
}

it("preserves opt-out without storing accounts in community local storage", async () => {
  const old = legacy(),
    local = store(),
    secure = store()
  await migrateEpaySettings(old, local, secure, now)
  expect(JSON.parse((await local.getItem(settings))!)).toEqual({
    version: 1,
    state: { notifyEnabled: false, accountSettings: {} },
  })
  expect(JSON.parse((await secure.getItem(cooldowns))!)).toEqual({
    recent: now - 10,
    other: now - 3,
  })
  expect(await old.getItem(settings)).toBeNull()
})

it("keeps the destination choice and the most recent cooldown after retry", async () => {
  const old = legacy()
  const existing = JSON.stringify({ version: 2, state: { notifyEnabled: true } })
  const local = store({ [settings]: existing }),
    secure = store({ [cooldowns]: JSON.stringify({ recent: now }) })
  await expect(
    migrateEpaySettings(
      old,
      local,
      {
        ...secure,
        async setItem() {
          throw Error("locked")
        },
      },
      now
    )
  ).rejects.toThrow("locked")
  expect(await old.getItem(settings)).not.toBeNull()
  await migrateEpaySettings(old, local, secure, now)
  await migrateEpaySettings(old, local, secure, now)
  expect(await local.getItem(settings)).toBe(existing)
  expect(JSON.parse((await secure.getItem(cooldowns))!)).toEqual({ recent: now, other: now - 3 })
})

it.each([1, 2])("returns a transient opt-out to schema %d on read failure", async (version) => {
  const original = JSON.stringify({ version, state: { notifyEnabled: true } })
  const local = store({ [settings]: original })
  const guarded = afterEpayMigration(
    local,
    async () => {
      throw Error("locked")
    },
    version
  )
  const recovered = JSON.parse((await guarded.getItem(settings))!)
  expect(recovered.version).toBe(version)
  expect(recovered.state.notifyEnabled).toBe(false)
  expect(await local.getItem(settings)).toBe(original)
})

it("keeps a v2 opt-out visible to 1.0.0 and leaves an unreadable choice intact", async () => {
  const original = JSON.stringify({ version: 2, state: { notifyEnabled: false } })
  const local = store({ [settings]: original })
  const guarded = afterEpayMigration(local, async () => {}, 1)
  const asV1 = JSON.parse((await guarded.getItem(settings))!)
  expect(asV1).toEqual({ version: 1, state: { notifyEnabled: false, accountSettings: {} } })
  expect(await local.getItem(settings)).toBe(original)
  await local.setItem(settings, "damaged")
  expect(JSON.parse((await guarded.getItem(settings))!).state.notifyEnabled).toBe(false)
  expect(await local.getItem(settings)).toBe("damaged")
})
