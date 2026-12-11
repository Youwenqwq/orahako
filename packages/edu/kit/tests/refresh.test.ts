import { describe, expect, it, vi } from "vitest"
import { createObservableSource, type ObservableSource } from "@orahako/sdk"
import type { QueryActivitySnapshot } from "@orahako/academic-sdk"
import { refreshActiveQueries, type RefreshableQueryService } from "../src/refresh"

interface TestActivity extends ObservableSource<QueryActivitySnapshot> {
  set(next: QueryActivitySnapshot): void
}

function createQueryService(
  refresh: (activity: TestActivity) => void
): RefreshableQueryService & { readonly invalidate: ReturnType<typeof vi.fn> } {
  const activity = createObservableSource<QueryActivitySnapshot>({
    loadingCount: 0,
    refreshingCount: 0,
    staleCount: 0,
  })
  const invalidate = vi.fn(() => refresh(activity))
  return { invalidate, activity }
}

describe("refreshActiveQueries", () => {
  it("invalidates active queries and resolves after activity settles", async () => {
    vi.useFakeTimers()
    try {
      const query = createQueryService((activity) => {
        activity.set({ loadingCount: 0, refreshingCount: 1, staleCount: 1 })
        setTimeout(() => activity.set({ loadingCount: 0, refreshingCount: 0, staleCount: 0 }), 5)
      })

      const pending = refreshActiveQueries(query)
      await vi.runAllTimersAsync()
      await pending

      expect(query.invalidate).toHaveBeenCalledOnce()
      expect(query.activity.getSnapshot()).toEqual({
        loadingCount: 0,
        refreshingCount: 0,
        staleCount: 0,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("waits for initial loading queries (loadingCount > 0) before resolving", async () => {
    vi.useFakeTimers()
    try {
      let settled = false
      const query = createQueryService((activity) => {
        activity.set({ loadingCount: 1, refreshingCount: 1, staleCount: 0 })
        // Cached queries finish refreshing first while an uncached query is still loading.
        setTimeout(() => activity.set({ loadingCount: 1, refreshingCount: 0, staleCount: 0 }), 5)
        setTimeout(() => activity.set({ loadingCount: 0, refreshingCount: 0, staleCount: 0 }), 20)
      })

      const pending = refreshActiveQueries(query).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(10)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(15)
      await pending
      expect(settled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("resolves immediately once fetches settle even when failed queries leave stale fallbacks", async () => {
    vi.useFakeTimers()
    try {
      let settled = false
      const query = createQueryService((activity) => {
        activity.set({ loadingCount: 0, refreshingCount: 1, staleCount: 1 })
        setTimeout(() => activity.set({ loadingCount: 0, refreshingCount: 0, staleCount: 1 }), 5)
      })

      const pending = refreshActiveQueries(query, 15_000).then(() => {
        settled = true
      })

      await vi.advanceTimersByTimeAsync(10)
      await pending
      expect(settled).toBe(true)
      expect(query.activity.getSnapshot()).toEqual({
        loadingCount: 0,
        refreshingCount: 0,
        staleCount: 1,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("returns after the timeout when activity never settles", async () => {
    vi.useFakeTimers()
    try {
      const query = createQueryService((activity) => {
        activity.set({ loadingCount: 0, refreshingCount: 1, staleCount: 1 })
      })

      const pending = refreshActiveQueries(query, 10)
      await vi.advanceTimersByTimeAsync(10)
      await pending

      expect(query.invalidate).toHaveBeenCalledOnce()
      expect(query.activity.getSnapshot()).toEqual({
        loadingCount: 0,
        refreshingCount: 1,
        staleCount: 1,
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
