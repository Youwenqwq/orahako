import { buildCalendarSyncEvents, serializeCalendarIcs } from "@orahako/academic-kit"
import type { ClassPeriod, Course, CurrentWeek, TermCalendar } from "@orahako/academic-sdk"
import { createObservableSource, type ObservableSource, type ScheduleEntry } from "@orahako/sdk"

import type { ScheduleSettingsStoreInstance, ScheduleWebcalSecretsStoreInstance } from "./stores"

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
  readonly secretsStore: ScheduleWebcalSecretsStoreInstance
  readonly identityScope: ObservableSource<string>
  readonly hydratedSources?: readonly ObservableSource<boolean>[]
  readonly dataSources: readonly ObservableSource<unknown>[]
  readonly resolveInput: (mode: "auto" | "manual") => WebcalSchedulePayloadInput
  readonly isAllowed?: () => boolean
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
  private readonly secretsStore: ScheduleWebcalSecretsStoreInstance
  private readonly identityScopeSource: ObservableSource<string>
  private readonly hydratedSources: readonly ObservableSource<boolean>[]
  private readonly resolveInput: (mode: "auto" | "manual") => WebcalSchedulePayloadInput
  private readonly isAllowed: () => boolean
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
    readonly webcalIncludePersonal: boolean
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
    this.secretsStore = options.secretsStore
    this.identityScopeSource = options.identityScope
    this.hydratedSources = options.hydratedSources ?? []
    this.resolveInput = options.resolveInput
    this.isAllowed = options.isAllowed ?? (() => true)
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
      webcalIncludePersonal: initial.webcalIncludePersonal,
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
    this.bindIdentityScope()
    if (initial.webcalEnabled) {
      this.scheduleAutoSync()
    }
  }

  private isHydrated(): boolean {
    if (!this.settingsStore.hydrated.getSnapshot()) return false
    if (!this.secretsStore.hydrated.getSnapshot()) return false
    return this.hydratedSources.every((source) => source.getSnapshot())
  }

  private isIdentityBound(): boolean {
    return (
      this.settingsStore.source.getSnapshot().webcalIdentityScope ===
      this.identityScopeSource.getSnapshot()
    )
  }

  private resetStatus(): void {
    this.statusSource.set({
      syncing: false,
      lastSyncedCount: null,
      lastSyncedAt: null,
      error: null,
    })
  }

  private bindIdentityScope(): void {
    if (!this.settingsStore.hydrated.getSnapshot()) return
    const identityScope = this.identityScopeSource.getSnapshot()
    if (this.settingsStore.source.getSnapshot().webcalIdentityScope === identityScope) return

    this.cancelDebounce()
    this.revision += 1
    this.lastSyncedHash = ""
    this.settingsStore.actions.setWebcalIdentityScope(identityScope)
    this.secretsStore.actions.setWriteToken(null)
    this.resetStatus()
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
    const includePersonal = settings.webcalIncludePersonal !== false
    const courses = includePersonal
      ? input.courses
      : input.courses.filter(
          (course) =>
            !course.scheduleId?.startsWith("custom:") &&
            !("customItemId" in course && Boolean(course.customItemId))
        )
    const extraEntries = includePersonal
      ? input.extraEntries
      : input.extraEntries.filter((entry) => entry.category === "exam")
    const events = buildCalendarSyncEvents({
      courses,
      extraEntries,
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
    if (
      !this.isAllowed() ||
      !this.isIdentityBound() ||
      !settings.webcalEnabled ||
      !settings.webcalReadToken ||
      !this.secretsStore.source.getSnapshot().writeToken
    ) {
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
      const currentWriteToken = this.secretsStore.source.getSnapshot().writeToken
      if (
        !this.isAllowed() ||
        !this.isIdentityBound() ||
        !current.webcalEnabled ||
        !current.webcalReadToken ||
        !currentWriteToken
      ) {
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
            writeToken: currentWriteToken,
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
        this.secretsStore.actions.setWriteToken(currentWriteToken)
        this.settingsStore.actions.setWebcalPublished({
          readToken: current.webcalReadToken,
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
    this.bindIdentityScope()
    const revision = ++this.revision
    return this.enqueue(async () => {
      if (this.disposed || revision !== this.revision || !this.isIdentityBound()) {
        return { readToken: "", count: 0 }
      }
      if (!this.isAllowed()) {
        throw new Error("onlineServices.cloudHostingDisabled")
      }
      const payload = this.buildPayload("manual")
      const current = this.settingsStore.source.getSnapshot()
      const currentWriteToken = this.secretsStore.source.getSnapshot().writeToken
      if (!payload.ready || payload.count === 0) {
        return { readToken: current.webcalReadToken ?? "", count: 0 }
      }

      this.statusSource.set({
        ...this.statusSource.getSnapshot(),
        syncing: true,
        error: null,
      })

      try {
        if (rotate && current.webcalReadToken && currentWriteToken) {
          await this.fetchImpl(this.endpoint, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              readToken: current.webcalReadToken,
              writeToken: currentWriteToken,
            }),
          }).catch(() => {})
        }

        const readToken =
          !rotate && current.webcalReadToken ? current.webcalReadToken : this.generateToken()
        const writeToken = !rotate && currentWriteToken ? currentWriteToken : this.generateToken()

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
          this.secretsStore.actions.setWriteToken(writeToken)
          this.settingsStore.actions.setWebcalPublished({
            readToken,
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
    const revision = ++this.revision
    this.lastSyncedHash = ""
    return this.enqueue(async () => {
      if (this.disposed || revision !== this.revision) return
      const current = this.settingsStore.source.getSnapshot()
      const currentWriteToken = this.secretsStore.source.getSnapshot().writeToken
      if (current.webcalReadToken && currentWriteToken) {
        await this.fetchImpl(this.endpoint, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            readToken: current.webcalReadToken,
            writeToken: currentWriteToken,
          }),
        }).catch(() => {})
      }
      if (!this.disposed && revision === this.revision) {
        this.settingsStore.actions.clearWebcal()
        this.secretsStore.actions.setWriteToken(null)
        this.resetStatus()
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
          current.webcalIncludePersonal !== prev.webcalIncludePersonal ||
          current.webcalWriteReminders !== prev.webcalWriteReminders ||
          (current.webcalWriteReminders &&
            current.classReminderMinutes !== prev.classReminderMinutes)

        this.previousSettings = {
          webcalEnabled: current.webcalEnabled,
          webcalIncludeExams: current.webcalIncludeExams,
          webcalIncludePersonal: current.webcalIncludePersonal,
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
      this.identityScopeSource.subscribe(() => {
        this.bindIdentityScope()
      }),
      this.secretsStore.hydrated.subscribe(() => {
        this.bindIdentityScope()
        this.scheduleAutoSync()
      }),
      this.settingsStore.hydrated.subscribe(() => {
        this.bindIdentityScope()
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
