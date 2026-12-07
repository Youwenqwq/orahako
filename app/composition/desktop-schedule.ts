import {
  buildSectionTimeMap,
  getAcademicClock,
  parseAcademicDateTime,
  resolveScheduleEntriesForDate,
  scheduleDate,
  scheduleWeek,
} from "@orahako/academic-kit"
import { definePlugin, PLUGIN_API_VERSION, type ScheduleEffectiveSnapshot } from "@orahako/sdk"

export const DESKTOP_SCHEDULE_CAPABILITY = "desktop.schedule@1"

interface DesktopClass {
  readonly name: string
  readonly classroom: string
  readonly startsAt: number
  readonly endsAt: number
}

function clockAt(date: string, minute: number, timeZone: string | undefined): number | undefined {
  if (minute < 0 || minute > 1440) return undefined
  const day = minute === 1440 ? scheduleDate(date, 1, 2) : date
  const clock = minute % 1440
  const hours = String(Math.floor(clock / 60)).padStart(2, "0")
  const minutes = String(clock % 60).padStart(2, "0")
  return parseAcademicDateTime(`${day}T${hours}:${minutes}:00`, timeZone)?.getTime()
}

const MAX_MENU_CLASSES = 100

export function buildDesktopClasses(
  { allEntries, calendar }: ScheduleEffectiveSnapshot,
  now: Date
): DesktopClass[] {
  const timeZone = calendar?.timeZone
  const today = getAcademicClock(now, timeZone).date
  const timeMap = buildSectionTimeMap(
    (calendar?.periods ?? []).map((period) => ({ ...period, isInUse: true }))
  )
  const classes: DesktopClass[] = []
  for (let offset = 0; offset < 7; offset += 1) {
    const date = scheduleDate(today, 1, offset + 1)
    const midday = parseAcademicDateTime(`${date}T12:00:00`, timeZone)
    if (!midday) continue
    const { weekday } = getAcademicClock(midday, timeZone)
    const termStart = calendar?.termStartDate
    const week = termStart ? scheduleWeek(date, termStart).week : undefined
    for (const { entry, time } of resolveScheduleEntriesForDate(
      allEntries,
      date,
      weekday,
      week && week > 0 && week <= (calendar?.totalWeeks ?? Infinity) ? week : undefined,
      timeMap
    )) {
      if (!time) continue
      const startsAt = clockAt(date, time.startMinute, timeZone)
      const endsAt = clockAt(date, time.endMinute, timeZone)
      if (startsAt === undefined || endsAt === undefined || endsAt <= startsAt) continue
      if (endsAt <= now.getTime()) continue
      classes.push({ name: entry.title, classroom: entry.location ?? "", startsAt, endsAt })
    }
  }
  classes.sort((a, b) => a.startsAt - b.startsAt)
  if (classes.length > MAX_MENU_CLASSES) classes.length = MAX_MENU_CLASSES
  return classes
}

export const desktopSchedulePlugin = definePlugin({
  manifest: {
    id: "orahako.desktop.schedule",
    name: "Mac 菜单栏日程",
    kind: "runtime",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    entry: "index.js",
    inject: ["native", "schedule", "session"],
    nativeCapabilities: [DESKTOP_SCHEDULE_CAPABILITY],
    providerIndependent: true,
  },
  inject: ["native", "schedule", "session"] as const,
  apply(ctx) {
    const { native, schedule, session } = ctx
    ctx.effect(() => {
      let disposed = false
      let lastSent: string | undefined
      let activeDay: string | undefined
      let queue = Promise.resolve()
      const sync = () => {
        queue = queue
          .then(async () => {
            if (disposed) return
            const current = session.getSnapshot()
            if (!current.hasHydrated) return
            const snapshot = schedule.getEffectiveSnapshot()
            const now = new Date()
            activeDay = getAcademicClock(now, snapshot.calendar?.timeZone).date
            const classes = current.isAuthenticated ? buildDesktopClasses(snapshot, now) : []
            const hash = JSON.stringify(classes)
            if (lastSent === hash) return
            if (current.isAuthenticated && classes.length > 0) {
              await native.capabilities.invoke(DESKTOP_SCHEDULE_CAPABILITY, "setClasses", {
                classes,
              })
            } else {
              await native.capabilities.invoke(DESKTOP_SCHEDULE_CAPABILITY, "clear")
            }
            lastSent = hash
          })
          .catch((error: unknown) => {
            if (!disposed) console.error("Mac menu bar schedule sync failed", error)
          })
      }
      const unsubscribeSchedule = schedule.subscribe(sync)
      const unsubscribeSession = session.subscribe(sync)
      const timer = setInterval(() => {
        const { calendar } = schedule.getEffectiveSnapshot()
        if (getAcademicClock(new Date(), calendar?.timeZone).date !== activeDay) sync()
      }, 60_000)
      sync()
      return async () => {
        disposed = true
        clearInterval(timer)
        unsubscribeSchedule()
        unsubscribeSession()
        await queue
        if (lastSent !== "[]") {
          await native.capabilities.invoke(DESKTOP_SCHEDULE_CAPABILITY, "clear")
        }
      }
    })
  },
})
