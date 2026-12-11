import { buildCalendarSyncEvents, serializeCalendarIcs } from "@orahako/academic-kit"
import type { ClassPeriod, Course, CurrentWeek, TermCalendar } from "@orahako/academic-sdk"
import { createObservableSource, type ObservableSource, type ScheduleEntry } from "@orahako/sdk"

import type { ScheduleSettingsStoreInstance } from "./stores"

export interface WebcalSyncStatus {
  readonly syncing: boolean
  readonly lastSyncedCount: number | null
  readonly lastSyncedAt: number | null
  readonly error: string | null
}

export interface WebcalSchedulePayloadInput {
  readonly courses: readonly Course[]
  readonly extraEntries: readonly ScheduleEntry[]
  readonly periods: readonly ClassPeriod[]
  readonly currentWeek: CurrentWeek | null
  readonly calendar?: TermCalendar
  readonly timeZone?: string
  readonly semester?: string
  /** False while primary academic schedule query has not loaded or user is logged out. */
  readonly ready: boolean
}

export interface WebcalFeedSyncControllerOptions {
  readonly endpoint: string
  readonly settingsStore: ScheduleSettingsStoreInstance
  readonly hydratedSources?: readonly ObservableSource<boolean>[]
  readonly dataSources: readonly ObservableSource<unknown>[]
  readonly resolveInput: (mode: "auto" | "manual") => WebcalSchedulePayloadInput
  readonly getExamTitlePrefix?: () => string
  readonly fetchImpl?: typeof fetch
  readonly generateToken?: () => string
  readonly now?: () => Date
  readonly debounceMs?: number
  readonly refreshIntervalMinutes?: number
}

export const DEFAULT_WEBCAL_DEBOUNCE_MS = 1500
export const DEFAULT_WEBCAL_REFRESH_INTERVAL_MINUTES = 60

export function generateWebcalToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  let binary = ""
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

export class WebcalFeedSyncController {
  readonly status: ObservableSource<WebcalSyncStatus>
  private readonly statusSource = createObservableSource<WebcalSyncStatus>({
    syncing: false,
    lastSyncedCount: null,
    lastSyncedAt: null,
    error: null,
  })
  private readonly endpoint: string
  private readonly settingsStore: ScheduleSettingsStoreInstance
  private readonly hydratedSources: readonly ObservableSource<boolean>[]
  private readonly resolveInput: (mode: "auto" | "manual") => WebcalSchedulePayloadInput
  private readonly getExamTitlePrefix: () => string
  private readonly fetchImpl: typeof fetch
  private readonly generateToken: () => string
  private readonly now: () => Date
  private readonly debounceMs: number
  private readonly refreshIntervalMinutes: number

  private queue: Promise<void> = Promise.resolve()
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private revision = 0
  private lastSyncedHash = ""
  private disposed = false
  private previousSettings: {
    readonly webcalEnabled: boolean
    readonly webcalIncludeExams: boolean
    readonly webcalWriteReminders: boolean
    readonly classReminderMinutes: number
  }
  private readonly unsubscribers: Array<() => void> = []

  constructor(options: WebcalFeedSyncControllerOptions) {
    this.status = {
      getSnapshot: this.statusSource.getSnapshot,
      subscribe: this.statusSource.subscribe,
    }
    this.endpoint = options.endpoint
    this.settingsStore = options.settingsStore
    this.hydratedSources = options.hydratedSources ?? []
    this.resolveInput = options.resolveInput
    this.getExamTitlePrefix = options.getExamTitlePrefix ?? (() => "【考试】")
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.generateToken = options.generateToken ?? generateWebcalToken
    this.now = options.now ?? (() => new Date())
    this.debounceMs = options.debounceMs ?? DEFAULT_WEBCAL_DEBOUNCE_MS
    this.refreshIntervalMinutes =
      options.refreshIntervalMinutes ?? DEFAULT_WEBCAL_REFRESH_INTERVAL_MINUTES

    const initial = this.settingsStore.source.getSnapshot()
    this.previousSettings = {
      webcalEnabled: initial.webcalEnabled,
      webcalIncludeExams: initial.webcalIncludeExams,
      webcalWriteReminders: initial.webcalWriteReminders,
      classReminderMinutes: initial.classReminderMinutes,
    }
    if (initial.webcalLastSyncedAt !== null || initial.webcalLastSyncedCount !== null) {
      this.statusSource.set({
        syncing: false,
        lastSyncedCount: initial.webcalLastSyncedCount,
        lastSyncedAt: initial.webcalLastSyncedAt,
        error: null,
      })
    }

    this.attachSubscriptions(options.dataSources)
    if (initial.webcalEnabled) {
      this.scheduleAutoSync()
    }
  }

  private isHydrated(): boolean {
    if (!this.settingsStore.hydrated.getSnapshot()) return false
    return this.hydratedSources.every((source) => source.getSnapshot())
  }

  private cancelDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation)
    this.queue = next.then(
      () => {},
      () => {}
    )
    return next
  }

  private buildPayload(mode: "auto" | "manual"): {
    readonly ics: string
    readonly count: number
    readonly hash: string
    readonly ready: boolean
  } {
    const settings = this.settingsStore.source.getSnapshot()
    const input = this.resolveInput(mode)
    if (!input.ready) {
      return { ics: "", count: 0, hash: "", ready: false }
    }
    const now = this.now()
    const events = buildCalendarSyncEvents({
      courses: input.courses,
      extraEntries: input.extraEntries,
      periods: input.periods,
      currentWeek: input.currentWeek,
      calendar: input.calendar,
      timeZone: input.timeZone,
      now,
      includeExams: settings.webcalIncludeExams,
      examTitlePrefix: this.getExamTitlePrefix(),
      remindMinutes: settings.webcalWriteReminders ? settings.classReminderMinutes : undefined,
    })
    const calendarLabel = input.semester ? `酸橙盒 · ${input.semester}` : "酸橙盒 · 日程"
    const hash = JSON.stringify([
      calendarLabel,
      input.timeZone ?? "",
      this.refreshIntervalMinutes,
      events,
    ])
    const ics =
      events.length > 0
        ? serializeCalendarIcs(events, {
            calendarName: calendarLabel,
            now,
            refreshIntervalMinutes: this.refreshIntervalMinutes,
          })
        : ""
    return { ics, count: events.length, hash, ready: true }
  }

  scheduleAutoSync(): void {
    if (this.disposed) return
    const settings = this.settingsStore.source.getSnapshot()
    if (!settings.webcalEnabled || !settings.webcalReadToken || !settings.webcalWriteToken) {
      this.cancelDebounce()
      return
    }
    this.cancelDebounce()
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.disposed) {
        void this.syncAuto()
      }
    }, this.debounceMs)
  }

  syncAuto(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const revision = ++this.revision
    return this.enqueue(async () => {
      if (this.disposed || revision !== this.revision) return
      if (!this.isHydrated()) return

      const current = this.settingsStore.source.getSnapshot()
      if (!current.webcalEnabled || !current.webcalReadToken || !current.webcalWriteToken) {
        return
      }

      const payload = this.buildPayload("auto")
      if (!payload.ready || payload.count === 0) return

      const persistedHash = current.webcalLastSyncedHash ?? ""
      if (payload.hash === this.lastSyncedHash || payload.hash === persistedHash) {
        this.lastSyncedHash = payload.hash
        return
      }

      this.statusSource.set({
        ...this.statusSource.getSnapshot(),
        syncing: true,
        error: null,
      })

      try {
        const response = await this.fetchImpl(this.endpoint, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            readToken: current.webcalReadToken,
            writeToken: current.webcalWriteToken,
            ics: payload.ics,
          }),
        })
        if (!response.ok) {
          const detail = await response.text().catch(() => "")
          throw new Error(detail || `HTTP ${response.status}`)
        }
        if (this.disposed || revision !== this.revision) return
        const syncedAt = this.now().getTime()
        this.lastSyncedHash = payload.hash
        this.settingsStore.actions.setWebcalPublished({
          readToken: current.webcalReadToken,
          writeToken: current.webcalWriteToken,
          count: payload.count,
          syncedAt,
          hash: payload.hash,
        })
        this.statusSource.set({
          syncing: false,
          lastSyncedCount: payload.count,
          lastSyncedAt: syncedAt,
          error: null,
        })
      } catch (err) {
        if (this.disposed || revision !== this.revision) return
        this.statusSource.set({
          ...this.statusSource.getSnapshot(),
          syncing: false,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })
  }

  publish(options: { readonly rotate?: boolean } = {}): Promise<{
    readonly readToken: string
    readonly count: number
  }> {
    const rotate = options.rotate === true
    this.cancelDebounce()
    const revision = ++this.revision
    return this.enqueue(async () => {
      const payload = this.buildPayload("manual")
      const current = this.settingsStore.source.getSnapshot()
      if (!payload.ready || payload.count === 0) {
        return { readToken: current.webcalReadToken ?? "", count: 0 }
      }

      this.statusSource.set({
        ...this.statusSource.getSnapshot(),
        syncing: true,
        error: null,
      })

      try {
        if (rotate && current.webcalReadToken && current.webcalWriteToken) {
          await this.fetchImpl(this.endpoint, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              readToken: current.webcalReadToken,
              writeToken: current.webcalWriteToken,
            }),
          }).catch(() => {})
        }

        const readToken =
          !rotate && current.webcalReadToken ? current.webcalReadToken : this.generateToken()
        const writeToken =
          !rotate && current.webcalWriteToken ? current.webcalWriteToken : this.generateToken()

        const response = await this.fetchImpl(this.endpoint, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ readToken, writeToken, ics: payload.ics }),
        })
        if (!response.ok) {
          const detail = await response.text().catch(() => "")
          throw new Error(detail || `HTTP ${response.status}`)
        }

        const syncedAt = this.now().getTime()
        if (!this.disposed && revision === this.revision) {
          this.lastSyncedHash = payload.hash
          this.settingsStore.actions.setWebcalPublished({
            readToken,
            writeToken,
            count: payload.count,
            syncedAt,
            hash: payload.hash,
          })
          this.statusSource.set({
            syncing: false,
            lastSyncedCount: payload.count,
            lastSyncedAt: syncedAt,
            error: null,
          })
        }
        return { readToken, count: payload.count }
      } catch (err) {
        if (!this.disposed && revision === this.revision) {
          this.statusSource.set({
            ...this.statusSource.getSnapshot(),
            syncing: false,
            error: err instanceof Error ? err.message : String(err),
          })
        }
        throw err
      }
    })
  }

  deleteFeed(): Promise<void> {
    this.cancelDebounce()
    this.revision += 1
    this.lastSyncedHash = ""
    return this.enqueue(async () => {
      const current = this.settingsStore.source.getSnapshot()
      if (current.webcalReadToken && current.webcalWriteToken) {
        await this.fetchImpl(this.endpoint, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            readToken: current.webcalReadToken,
            writeToken: current.webcalWriteToken,
          }),
        }).catch(() => {})
      }
      if (!this.disposed) {
        this.settingsStore.actions.clearWebcal()
        this.statusSource.set({
          syncing: false,
          lastSyncedCount: null,
          lastSyncedAt: null,
          error: null,
        })
      }
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.cancelDebounce()
    this.revision += 1
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      unsubscribe()
    }
    this.disposed = true
  }

  private attachSubscriptions(dataSources: readonly ObservableSource<unknown>[]): void {
    this.unsubscribers.push(
      this.settingsStore.source.subscribe(() => {
        const current = this.settingsStore.source.getSnapshot()
        const prev = this.previousSettings
        const optionsChanged =
          current.webcalIncludeExams !== prev.webcalIncludeExams ||
          current.webcalWriteReminders !== prev.webcalWriteReminders ||
          (current.webcalWriteReminders &&
            current.classReminderMinutes !== prev.classReminderMinutes)

        this.previousSettings = {
          webcalEnabled: current.webcalEnabled,
          webcalIncludeExams: current.webcalIncludeExams,
          webcalWriteReminders: current.webcalWriteReminders,
          classReminderMinutes: current.classReminderMinutes,
        }

        if (!current.webcalEnabled) {
          this.cancelDebounce()
          return
        }
        if (optionsChanged) {
          this.scheduleAutoSync()
        }
      }),
      this.settingsStore.hydrated.subscribe(() => {
        const snap = this.settingsStore.source.getSnapshot()
        if (
          this.statusSource.getSnapshot().lastSyncedAt === null &&
          (snap.webcalLastSyncedAt !== null || snap.webcalLastSyncedCount !== null)
        ) {
          this.statusSource.set({
            syncing: false,
            lastSyncedCount: snap.webcalLastSyncedCount,
            lastSyncedAt: snap.webcalLastSyncedAt,
            error: null,
          })
        }
        this.scheduleAutoSync()
      }),
      ...this.hydratedSources.map((source) =>
        source.subscribe(() => {
          this.scheduleAutoSync()
        })
      ),
      ...dataSources.map((source) =>
        source.subscribe(() => {
          this.scheduleAutoSync()
        })
      )
    )
  }
}
