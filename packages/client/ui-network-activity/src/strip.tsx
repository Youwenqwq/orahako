import { Loader2, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type {
  DerivedComponentProps,
  NetworkActivityCategory,
  NetworkActivityOutcome,
  NetworkActivitySnapshot,
  NetworkTask,
  ObservableSource,
  PluginLocale,
  SlotComponent,
  TranslationKeyOf,
  Translator,
} from "@orahako/sdk"
import { cn } from "@orahako/ui-primitives"
import type { NetworkActivityDictionary } from "./dictionary"
import type { ActivitySettingsStore } from "./state"

const SUMMARY_VISIBLE_MS = 4_000
const COMPACT_DONE_MS = 950
const COMPACT_ERROR_MS = 3_000
const TICK_MS = 100
const MAX_VISIBLE_REQUESTS = 3

const COMPACT_DONE_STYLE = `
@keyframes orahako-net-done-lifecycle {
  0% {
    opacity: 0;
    transform: scale(0.8);
  }
  18% {
    opacity: 1;
    transform: scale(1);
  }
  74% {
    opacity: 1;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(0.92);
  }
}
@keyframes orahako-net-done-check {
  from {
    stroke-dashoffset: 100;
  }
  to {
    stroke-dashoffset: 0;
  }
}
@keyframes orahako-net-done-dot {
  from {
    opacity: 0;
    transform: scale(0.5);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
[data-network-compact-done="ok"] {
  animation: orahako-net-done-lifecycle ${COMPACT_DONE_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
[data-network-compact-done="error"]:not([data-network-error-open=""]) {
  animation: orahako-net-done-lifecycle ${COMPACT_ERROR_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
[data-network-compact-done-check] {
  stroke-dasharray: 100;
  stroke-dashoffset: 100;
  animation: orahako-net-done-check 260ms cubic-bezier(0.22, 1, 0.36, 1) 60ms forwards;
}
[data-network-compact-done-dot] {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
  animation: orahako-net-done-dot 180ms cubic-bezier(0.22, 1, 0.36, 1) 180ms forwards;
}
@keyframes orahako-net-popover-in {
  0% {
    opacity: 0;
    transform: translateY(-6px) scale(0.95);
  }
  100% {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
[data-network-error-popover] {
  transform-origin: top left;
  animation: orahako-net-popover-in 210ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
@media (prefers-reduced-motion: reduce) {
  [data-network-compact-done],
  [data-network-compact-done-check],
  [data-network-compact-done-dot],
  [data-network-error-popover] {
    animation: none;
    stroke-dashoffset: 0;
    opacity: 1;
    transform: none;
  }
}
`.trim()

type CategoryTranslationKey = Extract<
  TranslationKeyOf<NetworkActivityDictionary>,
  `category.${string}`
>

const CATEGORY_KEYS: Readonly<Record<string, CategoryTranslationKey>> = {
  auth: "category.auth",
  academic: "category.academic",
  mobile: "category.mobile",
  "one-stop": "category.oneStop",
  campus: "category.campus",
  payment: "category.payment",
  wechat: "category.wechat",
  other: "category.other",
}

const STATUS_KEYS: Readonly<
  Record<
    NetworkActivityOutcome,
    Extract<TranslationKeyOf<NetworkActivityDictionary>, `status.${string}`>
  >
> = {
  ok: "status.ok",
  error: "status.error",
  aborted: "status.aborted",
}

const STATUS_CLASS: Readonly<Record<NetworkActivityOutcome, string>> = {
  ok: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
  aborted: "text-amber-600 dark:text-amber-400",
}

export function formatDuration(ms: number): string {
  const clamped = Math.max(0, ms)
  if (clamped < 1_000) return `${Math.max(1, Math.round(clamped))}ms`
  if (clamped < 10_000) return `${(clamped / 1_000).toFixed(1)}s`
  return `${Math.round(clamped / 1_000)}s`
}

function formatOffset(ms: number): string {
  return `+${(Math.max(0, ms) / 1_000).toFixed(1)}s`
}

function resolveActivityLabel(
  t: Translator<NetworkActivityDictionary>,
  translateExternal: (key: string, locale: PluginLocale) => string,
  locale: PluginLocale,
  label: string | undefined,
  category: NetworkActivityCategory
): string {
  if (label) {
    const external = translateExternal(label, locale)
    if (external !== label) return external
  }
  const categoryKey = CATEGORY_KEYS[category] ?? "category.other"
  return t(categoryKey)
}

interface FlowRow {
  readonly id: number
  readonly category: NetworkActivityCategory
  readonly label?: string
  readonly startedAt: number
  readonly durationMs: number
  readonly outcome?: NetworkActivityOutcome
}

function buildFlow(snapshot: NetworkActivitySnapshot, now: number): FlowRow[] {
  const completed = snapshot.history.map((record) => ({
    id: record.id,
    category: record.category,
    label: record.label,
    startedAt: record.startedAt,
    durationMs: record.durationMs,
    outcome: record.outcome,
  }))
  const running = snapshot.active.map((entry) => ({
    id: entry.id,
    category: entry.category,
    label: entry.label,
    startedAt: entry.startedAt,
    durationMs: Math.max(0, now - entry.startedAt),
    outcome: undefined,
  }))
  return [...completed, ...running].sort((a, b) => a.startedAt - b.startedAt)
}

function monotonicNow(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now()
}

/** Byte progress for single-request tasks, request count for batches, plain label for indeterminate single tasks. */
function taskLabel(t: Translator<NetworkActivityDictionary>, task: NetworkTask): string {
  const percent =
    task.byteTotal !== undefined && task.byteTotal > 0 && task.received !== undefined
      ? Math.min(100, Math.round((task.received / task.byteTotal) * 100))
      : undefined
  if (percent !== undefined) return t("taskBytes", { label: task.label, percent })
  if (task.total <= 1) return task.label
  const done = task.done + task.failed
  return t("taskCount", { label: task.label, done, total: task.total })
}

export type NetworkActivityPlacement = "inline" | "below"

export interface NetworkActivityStripInject {
  readonly placement?: NetworkActivityPlacement
  readonly translateExternal: (key: string, locale: PluginLocale) => string
  readonly hooks: {
    readonly activity: ObservableSource<NetworkActivitySnapshot>
  }
}

export type NetworkActivityStripProps = DerivedComponentProps<
  Record<string, never>,
  NetworkActivityDictionary,
  undefined,
  ActivitySettingsStore,
  NetworkActivityStripInject
>

export const NetworkActivityStrip: SlotComponent<NetworkActivityStripProps> = (props) => {
  const { t, locale, placement, translateExternal, useStore, useActivity } = props
  const density = useStore((state) => state.density)
  const showRequestLabel = useStore((state) => state.showRequestLabel)
  const showTiming = useStore((state) => state.showTiming)
  const showCompletionCheck = useStore((state) => state.showCompletionCheck)
  const snapshot = useActivity()
  const hasActive = snapshot.active.length > 0
  const tasks = snapshot.tasks
  const hasTasks = tasks.length > 0
  const isBusy = hasActive || hasTasks
  const isCompact = density === "compact"
  const activePlacement =
    placement === undefined ||
    (placement === "inline" && isCompact) ||
    (placement === "below" && !isCompact)
  const needsTick = activePlacement && isBusy && (!isCompact || showTiming)
  const [now, setNow] = useState(monotonicNow)
  const [summaryVisible, setSummaryVisible] = useState(false)
  const [compactDoneOutcome, setCompactDoneOutcome] = useState<"ok" | "error" | null>(null)
  const [compactDoneKey, setCompactDoneKey] = useState(0)
  const [errorDetailsOpen, setErrorDetailsOpen] = useState(false)
  const [errorPopoverPos, setErrorPopoverPos] = useState<{
    readonly top: number
    readonly left: number
    readonly width: number
  } | null>(null)
  const [debugDismissed, setDebugDismissed] = useState(false)
  const errorTriggerWrapRef = useRef<HTMLSpanElement | null>(null)
  const errorPopoverRef = useRef<HTMLDivElement | null>(null)
  const wasBusy = useRef(false)
  const session = snapshot.session
  const unresolvedFailures = session?.unresolvedFailures ?? []
  const lastOutcome = snapshot.history[snapshot.history.length - 1]?.outcome
  const compactOutcome: "ok" | "error" | null =
    unresolvedFailures.length > 0 ? "error" : lastOutcome === "ok" ? "ok" : null
  const failedRecords = compactDoneOutcome === "error" ? unresolvedFailures : []

  useEffect(() => {
    if (!needsTick) return
    setNow(monotonicNow())
    const timer = setInterval(() => setNow(monotonicNow()), TICK_MS)
    return () => clearInterval(timer)
  }, [needsTick])

  useEffect(() => {
    if (isBusy) {
      wasBusy.current = true
      setSummaryVisible(false)
      setCompactDoneOutcome(null)
      setErrorDetailsOpen(false)
      setDebugDismissed(false)
      return
    }
    if (!wasBusy.current) return
    wasBusy.current = false
    setSummaryVisible(true)
    const summaryTimer = setTimeout(() => setSummaryVisible(false), SUMMARY_VISIBLE_MS)

    if (density === "compact" && showCompletionCheck && compactOutcome !== null) {
      setCompactDoneKey((k) => k + 1)
      setCompactDoneOutcome(compactOutcome)
      setErrorDetailsOpen(false)
    }

    return () => {
      clearTimeout(summaryTimer)
    }
  }, [isBusy, density, showCompletionCheck, compactOutcome])

  useEffect(() => {
    if (compactDoneOutcome === null || errorDetailsOpen) return
    const durationMs = compactDoneOutcome === "error" ? COMPACT_ERROR_MS : COMPACT_DONE_MS
    const timer = setTimeout(() => setCompactDoneOutcome(null), durationMs)
    return () => clearTimeout(timer)
  }, [compactDoneOutcome, compactDoneKey, errorDetailsOpen])

  useEffect(() => {
    if (!errorDetailsOpen || typeof document === "undefined") {
      setErrorPopoverPos(null)
      return
    }
    const updatePosition = () => {
      const triggerEl = errorTriggerWrapRef.current
      if (
        !triggerEl ||
        typeof triggerEl.getBoundingClientRect !== "function" ||
        typeof window === "undefined"
      ) {
        setErrorPopoverPos(null)
        return
      }
      const rect = triggerEl.getBoundingClientRect()
      const viewportWidth = window.innerWidth || 360
      const margin = 12
      const width = Math.min(264, Math.max(200, viewportWidth - margin * 2))
      const left = Math.min(Math.max(margin, rect.left), viewportWidth - width - margin)
      const top = rect.bottom + 8
      setErrorPopoverPos({ top, left, width })
    }
    updatePosition()

    const handlePointerDown = (event: Event) => {
      const target = event.target
      if (target instanceof Node) {
        if (errorTriggerWrapRef.current?.contains(target)) return
        if (errorPopoverRef.current?.contains(target)) return
      }
      setErrorDetailsOpen(false)
      setCompactDoneOutcome(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setErrorDetailsOpen(false)
        setCompactDoneOutcome(null)
      }
    }
    document.addEventListener("pointerdown", handlePointerDown, true)
    document.addEventListener("keydown", handleKeyDown)
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", updatePosition)
    }
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true)
      document.removeEventListener("keydown", handleKeyDown)
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("resize", updatePosition)
      }
    }
  }, [errorDetailsOpen])

  if (!activePlacement) return null

  const showSummary = !isBusy && summaryVisible && session !== null && session.count > 0

  if (density === "compact") {
    if (hasTasks) {
      return (
        <span
          data-network-task=""
          className="pointer-events-none inline-flex min-w-0 items-center gap-1 text-[11px] leading-none text-muted-foreground tabular-nums"
        >
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="max-w-[9rem] truncate">{taskLabel(t, tasks[0]!)}</span>
          {tasks.length > 1 && <span className="shrink-0">+{tasks.length - 1}</span>}
        </span>
      )
    }
    if (!hasActive) {
      if (compactDoneOutcome === null || !showCompletionCheck) return null
      const isError = compactDoneOutcome === "error"
      if (isError) {
        if (failedRecords.length === 0) return null
        const primaryFailed = failedRecords[0]
        const primaryLabel = primaryFailed
          ? resolveActivityLabel(
              t,
              translateExternal,
              locale,
              primaryFailed.label,
              primaryFailed.category
            )
          : null
        const errorBadgeText =
          showRequestLabel && primaryLabel
            ? failedRecords.length > 1
              ? t("errorBadge.multiple", {
                  label: primaryLabel,
                  count: locale === "zh" ? failedRecords.length : failedRecords.length - 1,
                })
              : t("errorBadge.single", { label: primaryLabel })
            : null
        const popoverCard = errorDetailsOpen ? (
          <div
            ref={errorPopoverRef}
            role="dialog"
            data-network-error-popover=""
            style={
              errorPopoverPos
                ? {
                    position: "fixed",
                    top: `${errorPopoverPos.top}px`,
                    left: `${errorPopoverPos.left}px`,
                    width: `${errorPopoverPos.width}px`,
                  }
                : undefined
            }
            className={cn(
              "z-50 rounded-xl bg-card/95 p-2.5 text-left text-xs text-foreground shadow-lg ring-1 ring-border/60 backdrop-blur-md",
              !errorPopoverPos && "absolute top-full left-0 mt-1.5 w-60 max-w-[calc(100vw-2rem)]"
            )}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-border/40 pb-1.5">
              <span className="font-medium text-foreground">{t("errorBadge.title")}</span>
              <button
                type="button"
                aria-label={t("errorBadge.close")}
                onClick={() => {
                  setErrorDetailsOpen(false)
                  setCompactDoneOutcome(null)
                }}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
            <div className="flex max-h-48 flex-col gap-1 overflow-auto">
              {failedRecords.map((item) => (
                <div
                  key={item.id}
                  data-network-error-item=""
                  className="flex items-center justify-between gap-2 py-0.5 text-[11px]"
                >
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {resolveActivityLabel(t, translateExternal, locale, item.label, item.category)}
                  </span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    {formatDuration(item.durationMs)}
                  </span>
                  <span className="shrink-0 text-destructive">{t("status.error")}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null
        const canPortal =
          errorPopoverPos !== null && typeof document !== "undefined" && Boolean(document.body)

        return (
          <span
            ref={errorTriggerWrapRef}
            key={compactDoneKey}
            data-network-compact-done="error"
            data-network-error-open={errorDetailsOpen ? "" : undefined}
            className="relative inline-flex min-w-0 shrink-0 items-center"
          >
            <style data-network-compact-done-style="">{COMPACT_DONE_STYLE}</style>
            <button
              type="button"
              data-network-error-trigger=""
              aria-label={t("errorBadge.ariaLabel")}
              aria-expanded={errorDetailsOpen}
              onClick={() => setErrorDetailsOpen((open) => !open)}
              className={cn(
                "inline-flex max-w-[10.5rem] items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] leading-none text-destructive/90 transition-colors hover:bg-destructive/10 active:bg-destructive/15",
                errorDetailsOpen && "bg-destructive/10"
              )}
            >
              <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none" aria-hidden="true">
                <circle
                  cx="8"
                  cy="8"
                  r="6.25"
                  stroke="currentColor"
                  strokeOpacity="0.38"
                  strokeWidth="1.2"
                />
                <path
                  d="M8 4.8 V8.7"
                  pathLength={100}
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  data-network-compact-done-check=""
                />
                <circle
                  cx="8"
                  cy="11.15"
                  r="0.85"
                  fill="currentColor"
                  data-network-compact-done-dot=""
                />
              </svg>
              {errorBadgeText && <span className="truncate">{errorBadgeText}</span>}
            </button>
            {popoverCard && (canPortal ? createPortal(popoverCard, document.body) : popoverCard)}
          </span>
        )
      }
      return (
        <span
          key={compactDoneKey}
          data-network-compact-done="ok"
          aria-hidden="true"
          className="pointer-events-none inline-flex shrink-0 items-center text-foreground/80"
        >
          <style data-network-compact-done-style="">{COMPACT_DONE_STYLE}</style>
          <svg viewBox="0 0 16 16" className="size-3.5" fill="none">
            <circle
              cx="8"
              cy="8"
              r="6.25"
              stroke="currentColor"
              strokeOpacity="0.28"
              strokeWidth="1.2"
            />
            <path
              d="M4.8 8.2 L7 10.4 L11.4 5.8"
              pathLength={100}
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              data-network-compact-done-check=""
            />
          </svg>
        </span>
      )
    }
    const current = snapshot.active[0]!
    return (
      <span className="pointer-events-none inline-flex min-w-0 items-center gap-1 text-[11px] leading-none text-muted-foreground tabular-nums">
        <Loader2 className="size-3 shrink-0 animate-spin" />
        {showRequestLabel && (
          <span className="max-w-[7rem] truncate">
            {resolveActivityLabel(t, translateExternal, locale, current.label, current.category)}
          </span>
        )}
        {showTiming && (
          <span className="shrink-0 text-foreground/60">
            {formatDuration(now - current.startedAt)}
          </span>
        )}
        {showRequestLabel && snapshot.active.length > 1 && (
          <span className="shrink-0">+{snapshot.active.length - 1}</span>
        )}
      </span>
    )
  }

  if (density === "debug") {
    if ((!hasActive && !hasTasks && !showSummary) || debugDismissed) return null
    const flow = buildFlow(snapshot, now)
    const flowStart = flow[0]?.startedAt ?? now
    return (
      <div
        data-network-debug-panel=""
        className="pointer-events-none absolute inset-x-0 top-full z-20 px-3 pt-1.5 md:px-6"
      >
        <div className="pointer-events-auto mx-auto max-h-[45vh] w-full max-w-xl overflow-auto rounded-xl border border-border/50 bg-background/95 p-2.5 font-mono text-[11px] leading-relaxed shadow-lg backdrop-blur-md">
          <div className="mb-1 flex items-center justify-between gap-2 border-b border-border/30 pb-1 text-muted-foreground">
            <span className="shrink-0 font-medium">{t("debug.title")}</span>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate tabular-nums">
                {hasActive
                  ? t("debug.active", { count: snapshot.active.length })
                  : session && session.count > 0
                    ? t("summary", {
                        count: session.count,
                        total: formatDuration(session.totalMs),
                        slowest: resolveActivityLabel(
                          t,
                          translateExternal,
                          locale,
                          session.slowestLabel,
                          session.slowestCategory ?? "other"
                        ),
                        duration: formatDuration(session.slowestMs),
                      })
                    : null}
              </span>
              <button
                type="button"
                onClick={() => setDebugDismissed(true)}
                aria-label="Close"
                className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            </div>
          </div>
          {hasTasks && (
            <div className="mb-1 flex flex-col gap-0.5 border-b border-border/30 pb-1">
              {tasks.map((task) => (
                <span key={task.id} className="truncate tabular-nums" data-network-task="">
                  {t("status.loading")} · {taskLabel(t, task)}
                </span>
              ))}
            </div>
          )}
          <div className="flex flex-col">
            {flow.map((row) => (
              <div
                key={row.id}
                className="flex items-baseline gap-2 border-b border-border/10 py-0.5 last:border-0"
              >
                <span className="w-10 shrink-0 text-right text-muted-foreground/60 tabular-nums">
                  {formatOffset(row.startedAt - flowStart)}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    row.outcome === "error" && "text-destructive"
                  )}
                >
                  {resolveActivityLabel(t, translateExternal, locale, row.label, row.category)}
                </span>
                <span className="w-12 shrink-0 text-right text-foreground/70 tabular-nums">
                  {formatDuration(row.durationMs)}
                </span>
                <span
                  className={cn(
                    "w-11 shrink-0 text-right",
                    row.outcome ? STATUS_CLASS[row.outcome] : "text-muted-foreground"
                  )}
                >
                  {row.outcome ? t(STATUS_KEYS[row.outcome]) : t("status.loading")}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (!hasActive && !hasTasks && !showSummary) return null

  const visible = snapshot.active.slice(0, MAX_VISIBLE_REQUESTS)
  const hidden = snapshot.active.length - visible.length

  return (
    <div
      data-network-detailed-bar=""
      className="pointer-events-none absolute inset-x-0 top-full z-20 h-0"
    >
      <div className="absolute inset-x-0 top-0 flex h-5 items-center gap-2 overflow-hidden border-b border-border/20 bg-background/70 px-4 text-[11px] leading-none text-muted-foreground backdrop-blur-sm md:px-6">
        {hasActive || hasTasks ? (
          <>
            <Loader2 className="size-3 shrink-0 animate-spin" />
            <span className="shrink-0 font-medium">{t("live")}</span>
            {tasks.map((task) => (
              <span key={task.id} className="shrink-0 tabular-nums" data-network-task="">
                {taskLabel(t, task)}
              </span>
            ))}
            <span className="flex min-w-0 items-center gap-2 overflow-hidden">
              {visible.map((entry) => (
                <span
                  key={entry.id}
                  className="inline-flex shrink-0 items-center gap-1 tabular-nums"
                >
                  <span className="truncate">
                    {resolveActivityLabel(
                      t,
                      translateExternal,
                      locale,
                      entry.label,
                      entry.category
                    )}
                  </span>
                  <span className="text-foreground/60">
                    {formatDuration(now - entry.startedAt)}
                  </span>
                </span>
              ))}
              {hidden > 0 && <span className="shrink-0 tabular-nums">+{hidden}</span>}
            </span>
          </>
        ) : showSummary && session ? (
          <span className="truncate tabular-nums">
            {t("summary", {
              count: session.count,
              total: formatDuration(session.totalMs),
              slowest: resolveActivityLabel(
                t,
                translateExternal,
                locale,
                session.slowestLabel,
                session.slowestCategory ?? "other"
              ),
              duration: formatDuration(session.slowestMs),
            })}
            {session.failed > 0 && t("failed", { count: session.failed })}
          </span>
        ) : null}
      </div>
    </div>
  )
}
