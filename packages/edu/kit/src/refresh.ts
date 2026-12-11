import type { QueryService } from "@orahako/academic-sdk"

export type RefreshableQueryService = Pick<QueryService, "invalidate" | "activity">

const DEFAULT_TIMEOUT_MS = 15_000

/**
 * Invalidates every active query and resolves once no active queries remain
 * loading or refreshing. Used by pull-to-refresh surfaces so the spinner lives
 * for the whole refresh cycle without hanging on stale fallback snapshots left
 * behind by failed fetches.
 */
export async function refreshActiveQueries(
  query: RefreshableQueryService,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<void> {
  query.invalidate()
  const { promise, resolve } = Promise.withResolvers<void>()
  let settled = false
  let unsubscribe = (): void => {}
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    unsubscribe()
    resolve()
  }, timeoutMs)
  const finish = (): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    unsubscribe()
    resolve()
  }
  const check = (): void => {
    const activity = query.activity.getSnapshot()
    if (activity.loadingCount === 0 && activity.refreshingCount === 0) {
      finish()
    }
  }
  unsubscribe = query.activity.subscribe(check)
  setTimeout(check, 0)
  await promise
}
