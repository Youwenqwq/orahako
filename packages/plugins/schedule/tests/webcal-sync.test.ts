import { afterEach, describe, expect, it, vi } from "vitest"
import type { ClassPeriod, Course, CurrentWeek, TermCalendar } from "@orahako/academic-sdk"
import {
  createObservableSource,
  type PluginKeyValueStorage,
  type PluginStorageService,
  type ScheduleEntry,
} from "@orahako/sdk"
import { scheduleSettingsStore } from "../src/stores"
import { WebcalFeedSyncController, type WebcalSchedulePayloadInput } from "../src/webcal-sync"

function createMemoryKv(): PluginKeyValueStorage {
  const map = new Map<string, string>()
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value)
    },
    removeItem: async (key) => {
      map.delete(key)
    },
  }
}

const samplePeriods: ClassPeriod[] = [
  { section: 1, startTime: "08:00", endTime: "08:45", isInUse: true },
  { section: 2, startTime: "08:55", endTime: "09:40", isInUse: true },
]

const sampleCalendar: TermCalendar = {
  semester: "2026-2027-1",
  startDate: "2026-09-07",
  totalWeeks: 1,
  teachingWeeks: 1,
  isInUse: true,
}

const sampleWeek: CurrentWeek = {
  week: 1,
  weekday: 1,
  semester: "2026-2027-1",
  date: "2026-09-07",
}

const sampleCourse: Course = {
  name: "高等数学",
  classroom: "A101",
  weekDay: 1,
  startSection: 1,
  endSection: 2,
  weekList: [1],
  weeks: "1",
  scheduleId: "c1",
}

const sampleExam: ScheduleEntry = {
  id: "exam:math",
  sourceId: "exams",
  sourcePluginId: "orahako.exams",
  category: "exam",
  title: "高等数学期末",
  location: "B201",
  date: "2026-09-12",
  weekDay: 6,
  time: { startMinute: 9 * 60, endMinute: 11 * 60 },
}

describe("WebcalFeedSyncController", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("publishes with refresh headers, skips redundant cold-start syncs, and auto-syncs on data or option changes", async () => {
    const localBackend = createMemoryKv()
    const storage: PluginStorageService = {
      local: localBackend,
      secure: createMemoryKv(),
    }

    const calls: Array<{ method: string; body: Record<string, unknown> }> = []
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? "GET",
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
      })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch

    let tokenSeq = 0
    const generateToken = () => `token_${String(++tokenSeq).padStart(20, "0")}`

    const coursesSource = createObservableSource<readonly Course[]>([sampleCourse])
    const entriesSource = createObservableSource<readonly ScheduleEntry[]>([sampleExam])
    const readySource = createObservableSource<boolean>(true)
    const hydratedExtra = createObservableSource<boolean>(true)

    const resolveInput = (): WebcalSchedulePayloadInput => ({
      courses: coursesSource.getSnapshot(),
      extraEntries: entriesSource.getSnapshot(),
      periods: samplePeriods,
      currentWeek: sampleWeek,
      calendar: sampleCalendar,
      timeZone: "Asia/Shanghai",
      semester: "2026-2027-1",
      ready: readySource.getSnapshot(),
    })

    const settings1 = scheduleSettingsStore.create(storage)
    await vi.waitFor(() => {
      expect(settings1.hydrated.getSnapshot()).toBe(true)
    })

    const controller1 = new WebcalFeedSyncController({
      endpoint: "https://orahako.welain.com/api/calendar",
      settingsStore: settings1,
      hydratedSources: [hydratedExtra],
      dataSources: [coursesSource, entriesSource, readySource],
      resolveInput,
      fetchImpl,
      generateToken,
      debounceMs: 20,
      now: () => new Date("2026-09-01T00:00:00Z"),
    })

    // Manual publish creates subscription and writes refresh interval headers
    const published = await controller1.publish()
    expect(published.count).toBe(2)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe("PUT")
    expect(String(calls[0]?.body.ics)).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\n")
    expect(String(calls[0]?.body.ics)).toContain("X-PUBLISHED-TTL:PT1H\r\n")
    expect(settings1.source.getSnapshot().webcalLastSyncedHash).toBeTruthy()

    // Wait for persisted storage write
    await vi.waitFor(async () => {
      const raw = await localBackend.getItem("schedule-settings")
      expect(raw).toContain("webcalLastSyncedHash")
    })

    // Cold restart with identical data must NOT re-upload
    controller1.dispose()
    calls.length = 0

    const settings2 = scheduleSettingsStore.create(storage)
    await vi.waitFor(() => {
      expect(settings2.hydrated.getSnapshot()).toBe(true)
    })

    const controller2 = new WebcalFeedSyncController({
      endpoint: "https://orahako.welain.com/api/calendar",
      settingsStore: settings2,
      hydratedSources: [hydratedExtra],
      dataSources: [coursesSource, entriesSource, readySource],
      resolveInput,
      fetchImpl,
      generateToken,
      debounceMs: 20,
      now: () => new Date("2026-09-02T00:00:00Z"),
    })

    await controller2.syncAuto()
    expect(calls).toHaveLength(0)

    // Toggling webcalIncludeExams triggers debounced auto-sync
    settings2.actions.setWebcalIncludeExams(false)
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1)
    })
    expect(calls[0]?.method).toBe("PUT")
    expect(settings2.source.getSnapshot().webcalLastSyncedCount).toBe(1)

    // Updating courses triggers debounced auto-sync
    coursesSource.set([
      sampleCourse,
      { ...sampleCourse, name: "线性代数", scheduleId: "c2", weekDay: 2 },
    ])
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2)
    })
    expect(settings2.source.getSnapshot().webcalLastSyncedCount).toBe(2)

    // When not ready (e.g. logged out or loading), auto-sync must NOT overwrite cloud
    readySource.set(false)
    coursesSource.set([])
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls).toHaveLength(2)

    // Restore ready with courses, then rotate URL -> deletes old token and writes new token
    readySource.set(true)
    coursesSource.set([sampleCourse])
    const rotated = await controller2.publish({ rotate: true })
    expect(rotated.readToken).not.toBe(published.readToken)
    expect(calls.slice(-2).map((c) => c.method)).toEqual(["DELETE", "PUT"])

    // Delete feed clears state and stops future auto-syncs
    await controller2.deleteFeed()
    expect(calls.at(-1)?.method).toBe("DELETE")
    expect(settings2.source.getSnapshot().webcalEnabled).toBe(false)
    expect(settings2.source.getSnapshot().webcalLastSyncedHash).toBeNull()

    const countBeforeChange = calls.length
    coursesSource.set([{ ...sampleCourse, classroom: "C303" }])
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls).toHaveLength(countBeforeChange)

    controller2.dispose()
  })

  it("cancels pending debounced sync on dispose", async () => {
    const storage: PluginStorageService = {
      local: createMemoryKv(),
      secure: createMemoryKv(),
    }
    const settings = scheduleSettingsStore.create(storage)
    await vi.waitFor(() => {
      expect(settings.hydrated.getSnapshot()).toBe(true)
    })
    settings.actions.setWebcalPublished({
      readToken: "existing_read_token_1234567890",
      writeToken: "existing_write_token_123456789",
      count: 1,
      syncedAt: 1,
      hash: "stale-hash",
    })

    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const dataSource = createObservableSource(0)

    const controller = new WebcalFeedSyncController({
      endpoint: "https://orahako.welain.com/api/calendar",
      settingsStore: settings,
      dataSources: [dataSource],
      resolveInput: () => ({
        courses: [sampleCourse],
        extraEntries: [],
        periods: samplePeriods,
        currentWeek: sampleWeek,
        calendar: sampleCalendar,
        ready: true,
      }),
      fetchImpl: fetchSpy as unknown as typeof fetch,
      debounceMs: 50,
    })

    dataSource.set(1)
    controller.dispose()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
