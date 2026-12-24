import type { RateLimitDetails } from "@orahako/academic-sdk"
import { defineStore, type StoreInstance } from "@orahako/sdk"

export function formatRetryDuration(ms: number): {
  readonly minutes: number
  readonly seconds: number
} {
  const totalSeconds = Math.ceil(Math.max(0, ms) / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return { minutes, seconds }
}

export function formatRateLimitMessage<K extends string>(
  limit: RateLimitDetails,
  t: (key: K, params?: Readonly<Record<string, string | number>>) => string,
  windowKey: K,
  intervalKey: K
): string {
  const { minutes, seconds } = formatRetryDuration(limit.retryAfterMs)
  if (limit.reason === "window") {
    return t(windowKey, {
      minutes,
      seconds: seconds.toString().padStart(2, "0"),
    })
  }
  return t(intervalKey, { seconds })
}

export function getProviderRateLimitDetails(error: unknown): RateLimitDetails | null {
  if (typeof error !== "object" || error === null) return null
  if (!("code" in error) || error.code !== "RATE_LIMITED") return null
  const details = "details" in error ? error.details : undefined
  if (typeof details !== "object" || details === null) return null
  if (
    !("retryAfterMs" in details) ||
    typeof details.retryAfterMs !== "number" ||
    !Number.isFinite(details.retryAfterMs) ||
    details.retryAfterMs <= 0
  ) {
    return null
  }

  const retryAfterMs = details.retryAfterMs
  const reason =
    "reason" in details && (details.reason === "interval" || details.reason === "window")
      ? details.reason
      : undefined
  return { retryAfterMs, ...(reason ? { reason } : {}) }
}

export { REMEMBERED_PASSWORD_ARTIFACT, REMEMBERED_USERNAME_ARTIFACT } from "@orahako/academic-sdk"

export interface RememberedCredentialEntry {
  readonly username: string
  readonly password: string
}

export interface RememberedCredentialsState {
  readonly bySchool: Readonly<Record<string, RememberedCredentialEntry>>
}

export const rememberedCredentialsStore = defineStore({
  init: (): RememberedCredentialsState => ({
    bySchool: {},
  }),
  persist: {
    key: "remembered-credentials",
    mode: "secure",
    version: 1,
  },
  actions: {
    save(ctx, schoolId: string, entry: RememberedCredentialEntry) {
      if (!schoolId) return
      ctx.set((prev) => ({
        bySchool: {
          ...prev.bySchool,
          [schoolId]: entry,
        },
      }))
    },
    remove(ctx, schoolId: string) {
      if (!schoolId) return
      ctx.set((prev) => {
        if (!(schoolId in prev.bySchool)) return prev
        const next = { ...prev.bySchool }
        delete next[schoolId]
        return { bySchool: next }
      })
    },
  },
})

export type RememberedCredentialsStoreInstance = StoreInstance<
  RememberedCredentialsState,
  typeof rememberedCredentialsStore.spec.actions
>
