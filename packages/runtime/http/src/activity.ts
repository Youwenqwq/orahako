import type {
  HttpMethod,
  NetworkActivityCategory,
  NetworkActivityEntry,
  NetworkActivityOutcome,
  NetworkActivityRecord,
  NetworkActivitySession,
  NetworkActivitySnapshot,
  NetworkTaskHandle,
  NetworkTaskSpec,
  ObservableSource,
  PluginHttpActivityService,
} from "@orahako/sdk"

const SESSION_IDLE_MS = 2_000
const MAX_HISTORY = 100

export type FinishRequest = (outcome?: NetworkActivityOutcome) => void
export type ActivityLabeler = (url: string) => string | undefined
export type ActivityClassifier = (url: string) => NetworkActivityCategory | undefined

const emptySnapshot = (): NetworkActivitySnapshot => ({
  active: [],
  history: [],
  session: null,
  tasks: [],
  revision: 0,
})

interface MutableGroup {
  startedAt: number
  endedAt: number
  category: NetworkActivityCategory
  label?: string
}

interface MutableTask extends NetworkTaskSpec {
  id: number
  done: number
  failed: number
  received?: number
  byteTotal?: number
  startedAt: number
}

function normalizeTargetKey(method: HttpMethod, url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ""
    return `${method} ${parsed.toString()}`
  } catch {
    const hashIndex = url.indexOf("#")
    return `${method} ${hashIndex === -1 ? url : url.slice(0, hashIndex)}`
  }
}

interface MutableSession {
  startedAt: number
  endedAt: number
  count: number
  failed: number
  groups: Map<string, MutableGroup>
  targetRecords: Map<string, NetworkActivityRecord>
  lastEndedAt: number
}

/**
 * Host-side transport activity recorder.
 *
 * Classifies URLs synchronously through registered classifiers/labelers and
 * retains only coarse categories, labels, HTTP methods, and monotonic timings;
 * raw URLs, headers, bodies, and cookies never enter snapshots.
 */
export class HttpActivityRecorder implements PluginHttpActivityService {
  readonly state: ObservableSource<NetworkActivitySnapshot>

  private readonly active = new Map<number, NetworkActivityEntry>()
  private readonly listeners = new Set<() => void>()
  private readonly labelers = new Map<number, ActivityLabeler>()
  private readonly classifiers = new Map<number, ActivityClassifier>()
  private nextId = 1
  private nextLabelerId = 1
  private nextClassifierId = 1
  private nextTaskId = 1
  private readonly tasks = new Map<number, MutableTask>()
  private revision = 0
  private generation = 0
  private session: MutableSession | null = null
  private history: readonly NetworkActivityRecord[] = []
  private snapshot: NetworkActivitySnapshot = emptySnapshot()
  private snapshotDirty = false
  private notifyScheduled = false
  private notifyRafId: number | null = null
  private disposed = false
  private bytesFlushTimer: ReturnType<typeof setTimeout> | null = null
  private lastBytesPublishAt = 0
  private bytesDirty = false

  constructor() {
    this.state = {
      getSnapshot: this.getSnapshot,
      subscribe: this.subscribe,
    }
  }

  classifyRequest = (url: string): NetworkActivityCategory => {
    for (const classifier of this.classifiers.values()) {
      try {
        const category = classifier(url)
        if (category) return category
      } catch {
        // Provider classifiers are isolated from transport and other plugins.
      }
    }
    return "other"
  }

  registerClassifier = (classifier: ActivityClassifier): (() => void) => {
    if (this.disposed) return () => {}
    const id = this.nextClassifierId++
    this.classifiers.set(id, classifier)
    return () => {
      this.classifiers.delete(id)
    }
  }

  registerLabeler = (labeler: ActivityLabeler): (() => void) => {
    if (this.disposed) return () => {}
    const id = this.nextLabelerId++
    this.labelers.set(id, labeler)
    return () => {
      this.labelers.delete(id)
    }
  }

  getSnapshot = (): NetworkActivitySnapshot => {
    if (this.bytesDirty || this.snapshotDirty) {
      this.bytesDirty = false
      this.snapshotDirty = false
      this.snapshot = this.buildSnapshot()
    }
    return this.snapshot
  }

  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  beginTask = (spec: NetworkTaskSpec): NetworkTaskHandle => {
    const NOOP: NetworkTaskHandle = {
      id: 0,
      report: () => {},
      reportBytes: () => {},
      cancel: () => {},
    }
    if (this.disposed) return NOOP
    const total = Number.isSafeInteger(spec.total) && spec.total > 0 ? spec.total : 1
    const id = this.nextTaskId++
    const generation = this.generation
    this.tasks.set(id, {
      id,
      label: spec.label,
      total,
      done: 0,
      failed: 0,
      startedAt: performance.now(),
    })
    this.publish()
    return {
      id,
      report: (outcome = "ok") => {
        if (this.disposed || generation !== this.generation) return
        this.reportTask(id, outcome)
      },
      reportBytes: (received, byteTotal) => {
        if (this.disposed || generation !== this.generation) return
        this.reportTaskBytes(id, received, byteTotal)
      },
      cancel: () => {
        if (this.disposed || generation !== this.generation) return
        this.cancelTask(id)
      },
    }
  }

  /** Removes an open task without waiting for its remaining requests. */
  cancelTask = (id: number): void => {
    if (this.tasks.delete(id)) {
      this.clearBytesFlushTimer()
      this.bytesDirty = false
      this.publish()
    }
  }

  /** Counts a settled request toward `id`; unknown or finished tasks are ignored. */
  reportTask = (id: number, outcome: NetworkActivityOutcome = "ok"): void => {
    const task = this.tasks.get(id)
    if (!task || task.done + task.failed >= task.total) return
    if (this.bytesDirty) {
      this.clearBytesFlushTimer()
      this.bytesDirty = false
      this.publish()
    }
    if (outcome === "ok") task.done += 1
    else task.failed += 1
    if (task.done + task.failed >= task.total) {
      this.tasks.delete(id)
      this.clearBytesFlushTimer()
    }
    this.publish()
  }

  private clearNotifySchedule(): void {
    this.notifyScheduled = false
    if (this.notifyRafId !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.notifyRafId)
      }
      this.notifyRafId = null
    }
  }

  private clearBytesFlushTimer(): void {
    if (this.bytesFlushTimer !== null) {
      clearTimeout(this.bytesFlushTimer)
      this.bytesFlushTimer = null
    }
  }

  private reportTaskBytes(id: number, received: number, byteTotal?: number): void {
    const task = this.tasks.get(id)
    if (!task || task.total !== 1 || task.done + task.failed >= task.total) return
    const next = Number.isFinite(received) && received >= 0 ? received : 0
    if (task.received === next && task.byteTotal === byteTotal) return
    task.received = next
    if (byteTotal !== undefined && byteTotal > 0) task.byteTotal = byteTotal
    const now = performance.now()
    const elapsed = now - this.lastBytesPublishAt
    const completed = byteTotal !== undefined && byteTotal > 0 && next >= byteTotal
    if (completed || elapsed >= 60) {
      this.clearBytesFlushTimer()
      this.bytesDirty = false
      this.lastBytesPublishAt = now
      this.publish()
      return
    }
    this.bytesDirty = true
    if (this.bytesFlushTimer === null) {
      this.bytesFlushTimer = setTimeout(() => {
        this.bytesFlushTimer = null
        if (this.disposed) return
        this.bytesDirty = false
        this.lastBytesPublishAt = performance.now()
        this.publish()
      }, 60 - elapsed)
    }
  }

  beginRequest = (url: string, method: HttpMethod): FinishRequest => {
    if (this.disposed) return () => {}
    try {
      const startedAt = performance.now()
      const currentSession = this.ensureSession(startedAt)
      const category = this.classifyRequest(url)
      const label = this.resolveLabel(url)
      const targetKey = normalizeTargetKey(method, url)
      const groupKey = label ?? `category:${category}`
      if (!currentSession.groups.has(groupKey)) {
        currentSession.groups.set(groupKey, { startedAt, endedAt: startedAt, category, label })
      }
      const id = this.nextId++
      const entry: NetworkActivityEntry = {
        id,
        category,
        ...(label !== undefined ? { label } : {}),
        method,
        startedAt,
      }
      this.active.set(id, entry)
      this.schedulePublish()

      const generation = this.generation
      let finished = false
      return (outcome = "ok") => {
        if (finished) return
        finished = true
        if (this.disposed || generation !== this.generation) return
        try {
          const endedAt = performance.now()
          this.active.delete(id)
          const current = this.session ?? this.createSession(startedAt)
          this.session = current
          const key = entry.label ?? `category:${entry.category}`
          const group = current.groups.get(key) ?? {
            startedAt,
            endedAt,
            category: entry.category,
            label: entry.label,
          }
          current.groups.set(key, group)
          group.endedAt = endedAt
          current.count += 1
          if (outcome !== "ok") current.failed += 1
          current.lastEndedAt = endedAt
          current.endedAt = endedAt
          const record: NetworkActivityRecord = {
            id,
            category: entry.category,
            ...(entry.label !== undefined ? { label: entry.label } : {}),
            method: entry.method,
            startedAt,
            endedAt,
            durationMs: Math.max(0, endedAt - startedAt),
            outcome,
          }
          current.targetRecords.set(targetKey, record)
          const nextHistory =
            this.history.length >= MAX_HISTORY
              ? this.history.slice(this.history.length - MAX_HISTORY + 1)
              : this.history.slice()
          nextHistory.push(record)
          this.history = nextHistory
          this.schedulePublish()
        } catch {
          // Keep instrumentation failure isolated from the transport.
        }
      }
    } catch {
      return () => {}
    }
  }

  reset(): void {
    this.clearBytesFlushTimer()
    this.clearNotifySchedule()
    this.bytesDirty = false
    this.snapshotDirty = false
    this.lastBytesPublishAt = 0
    this.generation += 1
    this.active.clear()
    this.listeners.clear()
    this.labelers.clear()
    this.classifiers.clear()
    this.session = null
    this.history = []
    this.revision = 0
    this.snapshot = emptySnapshot()
    this.nextId = 1
    this.nextLabelerId = 1
    this.nextClassifierId = 1
    this.tasks.clear()
    this.nextTaskId = 1
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private resolveLabel(url: string): string | undefined {
    for (const labeler of this.labelers.values()) {
      try {
        const label = labeler(url)
        if (typeof label === "string" && label.length > 0) return label
      } catch {
        // Broken labelers must never affect requests or other labelers.
      }
    }
    return undefined
  }

  private createSession(now: number): MutableSession {
    return {
      startedAt: now,
      endedAt: now,
      count: 0,
      failed: 0,
      groups: new Map(),
      targetRecords: new Map(),
      lastEndedAt: now,
    }
  }

  private ensureSession(now: number): MutableSession {
    if (
      this.session &&
      (this.active.size > 0 || now - this.session.lastEndedAt <= SESSION_IDLE_MS)
    ) {
      return this.session
    }
    this.session = this.createSession(now)
    this.history = []
    return this.session
  }

  private buildSnapshot(): NetworkActivitySnapshot {
    this.revision += 1
    return {
      active: Array.from(this.active.values()),
      history: this.history,
      session: this.session ? this.snapshotSession(this.session) : null,
      tasks: Array.from(this.tasks.values(), (task) => ({ ...task })),
      revision: this.revision,
    }
  }

  private publish(): void {
    this.clearNotifySchedule()
    this.bytesDirty = false
    this.snapshotDirty = false
    this.snapshot = this.buildSnapshot()
    this.notifyListeners()
  }

  private schedulePublish(): void {
    this.snapshotDirty = true
    if (this.listeners.size === 0 || this.notifyScheduled) return
    this.notifyScheduled = true
    const generation = this.generation
    const flush = () => {
      this.notifyRafId = null
      if (!this.notifyScheduled) return
      this.notifyScheduled = false
      if (this.disposed || generation !== this.generation) return
      if (this.snapshotDirty || this.bytesDirty) {
        this.bytesDirty = false
        this.snapshotDirty = false
        this.snapshot = this.buildSnapshot()
      }
      this.notifyListeners()
    }
    if (typeof requestAnimationFrame === "function") {
      this.notifyRafId = requestAnimationFrame(flush)
    } else {
      queueMicrotask(flush)
    }
  }

  private notifyListeners(): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener()
      } catch {
        // Diagnostics must never break a request or another subscriber.
      }
    }
  }

  private snapshotSession(current: MutableSession): NetworkActivitySession {
    let slowestGroup: MutableGroup | null = null
    let slowestMs = 0
    for (const group of current.groups.values()) {
      const duration = Math.max(0, group.endedAt - group.startedAt)
      if (duration >= slowestMs) {
        slowestGroup = group
        slowestMs = duration
      }
    }
    const unresolvedFailures: NetworkActivityRecord[] = []
    for (const record of current.targetRecords.values()) {
      if (record.outcome === "error") unresolvedFailures.push(record)
    }
    return {
      startedAt: current.startedAt,
      endedAt: current.endedAt,
      totalMs: Math.max(0, current.endedAt - current.startedAt),
      count: current.count,
      failed: current.failed,
      unresolvedFailed: unresolvedFailures.length,
      unresolvedFailures,
      slowestCategory: slowestGroup?.category ?? null,
      ...(slowestGroup?.label !== undefined ? { slowestLabel: slowestGroup.label } : {}),
      slowestMs,
    }
  }
}

export { HttpActivityRecorder as NetworkActivityRuntime }
