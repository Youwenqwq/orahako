import { useCallback, useEffect, useState } from "react"
import type { AcademicScheduleRules, ClassPeriod, Course } from "@orahako/academic-sdk"
import { Badge, cn } from "@orahako/ui-primitives"
import { GripVertical, History, Plus } from "lucide-react"

import {
  scheduleDate,
  scheduleOccurrence,
  scheduleWeek,
  type ScheduleOccurrence,
  type SchedulePatch,
  type ScheduleTrace,
} from "./schedule-patches"

export const SCHEDULE_DAYS = [1, 2, 3, 4, 5, 6, 7] as const

/** Neutral default: no break rows until a school configures them. */
export const DEFAULT_SCHEDULE_BREAK_RULES: Pick<
  AcademicScheduleRules,
  "lunchAfter" | "dinnerAfter"
> = {
  lunchAfter: 0,
  dinnerAfter: 0,
}

export type WeekdayTuple = readonly [string, string, string, string, string, string, string]

export interface ScheduleEditorLabels {
  adjustmentMark: string
  dayAdjusted: string
  courseAdjusted: string
  dragDay: (date: string) => string
  traceKind: Record<ScheduleTrace["kind"], string>
  movedTo: (date: string) => string
}

export interface ScheduleEmptyCellTarget {
  readonly week: number
  readonly day: number
  readonly section: number
  readonly date?: string
}

export interface ScheduleLabels {
  weekdayShort: WeekdayTuple
  weekdayNames: WeekdayTuple
  noData: string
  lunchBreak: string
  dinnerBreak: string
  overlap: string
  overlapDialogTitle: (params: { weekday: string; section: number }) => string
  overlapCourses: (params: { count: number }) => string
  weeks?: string
  sections?: string
  onlineTag?: string
  personalTag?: string
  examTag: string
  examTime: string
  examLocation: string
  examSeat: string
  closeDialog?: string
  addToCell?: string
  editor?: ScheduleEditorLabels
}

export interface ScheduleEditorState {
  enabled: boolean
  editing: boolean
  adjustedDates: ReadonlySet<string>
  adjustedCourses: ReadonlySet<string>
  coursePatchIds: ReadonlySet<string>
  termStartDate: string
  traces: readonly ScheduleTrace[]
  courses: readonly ScheduleOccurrence[]
  draggingOccurrenceIds?: ReadonlySet<string>
  draggingDate?: string | null
  isDragging?: () => boolean
  selectCourse?: (course: Course) => boolean
  selectDay?: (date: string) => void
  onTraceClick?: (id: string) => void
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>()
const EMPTY_TRACES: readonly ScheduleTrace[] = []
const EMPTY_OCCURRENCES: readonly ScheduleOccurrence[] = []

export const DEFAULT_SCHEDULE_EDITOR_STATE: ScheduleEditorState = {
  enabled: false,
  editing: false,
  adjustedDates: EMPTY_SET,
  adjustedCourses: EMPTY_SET,
  coursePatchIds: EMPTY_SET,
  termStartDate: "",
  traces: EMPTY_TRACES,
  courses: EMPTY_OCCURRENCES,
}

export function courseHasScheduleTrace(course: Course, traces: readonly ScheduleTrace[]): boolean {
  const occurrence = scheduleOccurrence(course)
  return (
    !!occurrence &&
    traces.some(
      (trace) =>
        trace.date === occurrence.date &&
        trace.startSection <= course.endSection &&
        trace.endSection >= course.startSection
    )
  )
}

export function computeScheduleGridRows(
  periods: readonly ClassPeriod[],
  rules: Pick<AcademicScheduleRules, "lunchAfter" | "dinnerAfter"> = DEFAULT_SCHEDULE_BREAK_RULES
) {
  const sectionToRow = new Map<number, number>()
  let row = 2
  let lunchRow: number | null = null
  let dinnerRow: number | null = null
  const sectionSet = new Set(periods.map((p) => p.section))
  for (const p of periods) {
    if (p.section === rules.lunchAfter + 1 && sectionSet.has(rules.lunchAfter)) {
      lunchRow = row
      row++
    }
    if (p.section === rules.dinnerAfter + 1 && sectionSet.has(rules.dinnerAfter)) {
      dinnerRow = row
      row++
    }
    sectionToRow.set(p.section, row)
    row++
  }
  return {
    sectionToRow,
    totalRows: row - 1,
    lunchRow,
    dinnerRow,
  }
}

export function ScheduleAdjustmentBadge({
  kind,
  editorLabels,
}: {
  kind: SchedulePatch["kind"]
  editorLabels?: ScheduleEditorLabels
}) {
  if (!editorLabels) return null
  const label = kind === "day" ? editorLabels.dayAdjusted : editorLabels.courseAdjusted
  return (
    <Badge
      variant="secondary"
      className="mr-0.5 h-[11px] rounded-[3px] px-0.5 py-0 align-baseline text-[8px] leading-none"
      title={label}
      aria-label={label}
    >
      {editorLabels.adjustmentMark}
    </Badge>
  )
}

export function isCourseAdjusted(course: Course, editor: ScheduleEditorState): boolean {
  const occurrence = scheduleOccurrence(course)
  if (!occurrence) return false
  return editor.adjustedCourses.has(occurrence.occurrenceId) || Boolean(occurrence.overridden)
}

export function ScheduleDayLabel({
  day,
  weekdayShort,
}: {
  week?: number
  day: (typeof SCHEDULE_DAYS)[number]
  weekdayShort: WeekdayTuple
  editor?: ScheduleEditorState
  editorLabels?: ScheduleEditorLabels
}) {
  return <span className="inline-flex items-center text-[11px]">{weekdayShort[day - 1]}</span>
}

export function ScheduleDayAdjustedIndicator({
  week,
  day,
  editor,
  editorLabels,
}: {
  week: number
  day: (typeof SCHEDULE_DAYS)[number]
  editor: ScheduleEditorState
  editorLabels?: ScheduleEditorLabels
}) {
  const adjusted =
    Boolean(editor.termStartDate) &&
    editor.adjustedDates.has(scheduleDate(editor.termStartDate, week, day))
  if (!adjusted) return null
  const label = editorLabels?.dayAdjusted
  return (
    <span
      data-schedule-adjusted="day"
      title={label}
      aria-label={label}
      className="pointer-events-none absolute right-0 bottom-0.5 left-0 mx-auto h-[2.5px] w-4 rounded-full bg-primary/65"
    />
  )
}

export function ScheduleCourseAdjustedIndicator({
  course,
  editor,
  editorLabels,
}: {
  course: Course
  editor: ScheduleEditorState
  editorLabels?: ScheduleEditorLabels
}) {
  if (!isCourseAdjusted(course, editor)) return null
  const label = editorLabels?.courseAdjusted
  return (
    <span
      data-schedule-adjusted="course"
      title={label}
      aria-label={label}
      className="pointer-events-none absolute right-0 bottom-1 left-0 mx-auto h-[2.5px] w-5 rounded-full bg-foreground/35"
    />
  )
}

export function ScheduleDayHandle({
  week,
  day,
  editor,
  editorLabels,
}: {
  week: number
  day: (typeof SCHEDULE_DAYS)[number]
  editor: ScheduleEditorState
  editorLabels?: ScheduleEditorLabels
}) {
  if (!editor.editing || !editor.termStartDate) return null
  const date = scheduleDate(editor.termStartDate, week, day)
  const isDraggingDay = editor.draggingDate === date
  return (
    <button
      type="button"
      draggable={false}
      data-schedule-day={date}
      disabled={!editor.enabled}
      className={cn(
        "flex min-h-7 w-full cursor-grab touch-none items-center justify-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing enabled:hover:bg-accent disabled:opacity-50",
        isDraggingDay && "bg-primary/15 text-primary"
      )}
      aria-label={editorLabels ? editorLabels.dragDay(date) : date}
      onClick={() => editor.selectDay?.(date)}
    >
      <GripVertical className="size-3.5" />
    </button>
  )
}

export function SchedulePatchedLabel({
  course,
  editor,
  editorLabels,
}: {
  course: Course
  editor: ScheduleEditorState
  editorLabels?: ScheduleEditorLabels
}) {
  const occurrence = scheduleOccurrence(course)
  if (!occurrence) return null
  if (!editor.adjustedCourses.has(occurrence.occurrenceId) && !occurrence.overridden) return null
  return <ScheduleAdjustmentBadge kind="course" editorLabels={editorLabels} />
}

export function ScheduleOnlineBadge({ course, label }: { course: Course; label?: string }) {
  if (course.deliveryMode !== "online" || !label) return null
  return (
    <Badge
      variant="outline"
      className="mr-0.5 h-[12px] border-sky-500/50 bg-sky-500/15 px-1 py-0 align-baseline text-[8px] leading-none text-sky-700 dark:text-sky-300"
    >
      {label}
    </Badge>
  )
}

export function ScheduleGridTraces({
  week,
  sectionToRow,
  editor,
  editorLabels,
}: {
  week: number
  sectionToRow: Map<number, number>
  editor: ScheduleEditorState
  editorLabels?: ScheduleEditorLabels
}) {
  if (!editor.editing || !editor.termStartDate || editor.traces.length === 0) return null
  const groups = new Map<
    string,
    { day: number; start: number; end: number; traces: ScheduleTrace[] }
  >()
  for (const trace of editor.traces) {
    const position = scheduleWeek(trace.date, editor.termStartDate)
    if (position.week !== week) continue
    const start = sectionToRow.get(trace.startSection)
    const end = sectionToRow.get(trace.endSection)
    if (!start || !end) continue
    const key = `${position.weekday}:${start}:${end}`
    const group = groups.get(key)
    if (group) group.traces.push(trace)
    else groups.set(key, { day: position.weekday, start, end, traces: [trace] })
  }
  return Array.from(groups.entries()).map(([key, group]) => {
    const occupied = editor.courses.some((course) =>
      group.traces.some(
        (trace) =>
          course.date === trace.date &&
          course.startSection <= trace.endSection &&
          course.endSection >= trace.startSection
      )
    )
    return (
      <div
        key={key}
        className={cn(
          "pointer-events-none relative z-30 m-0.5 flex flex-col gap-0.5 overflow-hidden rounded-md",
          occupied
            ? "justify-end"
            : "justify-start border border-dashed border-muted-foreground/60 bg-background/75"
        )}
        style={{ gridColumn: group.day + 1, gridRow: `${group.start} / ${group.end + 1}` }}
      >
        {group.traces.map((trace, index) => {
          const kindText = editorLabels?.traceKind[trace.kind] ?? trace.kind
          const statusText =
            trace.kind === "moved" && editorLabels
              ? editorLabels.movedTo(occupied ? trace.targetDate.slice(5) : trace.targetDate)
              : kindText
          return (
            <button
              key={`${trace.patchId}:${index}`}
              type="button"
              disabled={editor.editing && !editor.enabled}
              className={cn(
                "pointer-events-auto flex w-full flex-col gap-0.5 text-left text-[9.5px] leading-tight text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                occupied
                  ? "rounded-sm border border-dashed border-muted-foreground/60 bg-background/95 px-1 py-0.5"
                  : "flex-1 p-1 transition-colors hover:bg-accent/40"
              )}
              title={`${trace.name} · ${kindText} · ${trace.targetDate}`}
              onClick={() => editor.onTraceClick?.(trace.patchId)}
            >
              {!occupied && <span className="line-clamp-3 font-medium">{trace.name}</span>}
              <span className="flex items-start gap-0.5">
                <History className="mt-px size-2.5 shrink-0" />
                <span>{statusText}</span>
              </span>
            </button>
          )
        })}
      </div>
    )
  })
}

export function isSameScheduleEmptyCell(
  a: ScheduleEmptyCellTarget | null,
  b: ScheduleEmptyCellTarget | null
): boolean {
  return !!a && !!b && a.week === b.week && a.day === b.day && a.section === b.section
}

export function useArmedEmptyCell({
  enabled,
  selectedWeek,
  onConfirm,
}: {
  enabled: boolean
  selectedWeek: number
  onConfirm?: (cell: ScheduleEmptyCellTarget) => void
}) {
  const [armedCell, setArmedCell] = useState<ScheduleEmptyCellTarget | null>(null)
  const activeArmedCell = enabled && armedCell && armedCell.week === selectedWeek ? armedCell : null

  const clearArmedCell = useCallback(() => {
    setArmedCell(null)
  }, [])

  useEffect(() => {
    if (!activeArmedCell) return
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("[data-schedule-armed-cell], [data-schedule-empty-cell]")
      ) {
        return
      }
      setArmedCell(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setArmedCell(null)
    }
    document.addEventListener("pointerdown", handlePointerDown, true)
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true)
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [activeArmedCell])

  const handleEmptyCellPress = useCallback(
    (cell: ScheduleEmptyCellTarget) => {
      if (!enabled || !onConfirm) return
      if (isSameScheduleEmptyCell(activeArmedCell, cell)) {
        setArmedCell(null)
        onConfirm(cell)
        return
      }
      setArmedCell(cell)
    },
    [activeArmedCell, enabled, onConfirm]
  )

  return {
    armedCell: activeArmedCell,
    clearArmedCell,
    handleEmptyCellPress: enabled && onConfirm ? handleEmptyCellPress : undefined,
  }
}

export function ScheduleArmedEmptyCellOverlay({
  label,
  compact = false,
  roundedClass = "rounded-lg",
  onConfirm,
}: {
  label?: string
  compact?: boolean
  roundedClass?: string
  onConfirm: () => void
}) {
  return (
    <button
      type="button"
      data-schedule-armed-cell=""
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        onConfirm()
      }}
      className={cn(
        "absolute inset-0.5 z-[5] flex animate-in cursor-pointer items-center justify-center bg-primary/10 text-primary/85 ring-1 ring-primary/30 transition-[background-color,transform,opacity] duration-150 zoom-in-95 fade-in ring-inset hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-ring active:scale-95 active:bg-primary/20 dark:bg-primary/14 dark:text-primary/90 dark:ring-primary/35 dark:hover:bg-primary/20",
        roundedClass
      )}
    >
      <Plus className={compact ? "size-3.5" : "size-4"} strokeWidth={2.25} />
    </button>
  )
}
