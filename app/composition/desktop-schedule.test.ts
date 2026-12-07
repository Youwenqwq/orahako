import type { ScheduleEffectiveSnapshot, ScheduleEntry } from "@orahako/sdk"
import { describe, expect, it } from "vitest"
import { buildDesktopClasses } from "./desktop-schedule"

const recurring: ScheduleEntry = {
  id: "weekly",
  sourceId: "timetable",
  sourcePluginId: "orahako.schedule",
  category: "course",
  title: "本周课程",
  weekDay: 2,
  weekList: [2],
  sections: { startSection: 1, endSection: 1 },
  location: "教学楼",
}

function snapshot(allEntries: ScheduleEntry[]): ScheduleEffectiveSnapshot {
  return {
    entries: [],
    sources: [],
    allEntries,
    calendar: {
      timeZone: "Asia/Shanghai",
      termStartDate: "2026-11-23",
      totalWeeks: 12,
      periods: [{ section: 1, startTime: "08:00", endTime: "09:00" }],
    },
  }
}

describe("Mac menu schedule", () => {
  it("uses the school day, shows ongoing classes, and keeps dated overrides and personal items", () => {
    const result = buildDesktopClasses(
      snapshot([
        recurring,
        { ...recurring, id: "wrong-week", title: "非本周课程", weekList: [1] },
        { ...recurring, id: "moved", title: "补课", date: "2026-12-02" },
        {
          ...recurring,
          id: "personal",
          category: "personal",
          title: "个人日程",
          sections: undefined,
          time: { startMinute: 1430, endMinute: 1440 },
          date: "2026-12-01",
        },
        { ...recurring, id: "outside", title: "下周提醒范围外", date: "2026-12-08" },
      ]),
      new Date("2026-12-01T08:30:00+08:00")
    )

    expect(result).toEqual([
      {
        name: "本周课程",
        classroom: "教学楼",
        startsAt: Date.parse("2026-12-01T00:00:00Z"),
        endsAt: Date.parse("2026-12-01T01:00:00Z"),
      },
      {
        name: "个人日程",
        classroom: "教学楼",
        startsAt: Date.parse("2026-12-01T15:50:00Z"),
        endsAt: Date.parse("2026-12-01T16:00:00Z"),
      },
      {
        name: "补课",
        classroom: "教学楼",
        startsAt: Date.parse("2026-12-02T00:00:00Z"),
        endsAt: Date.parse("2026-12-02T01:00:00Z"),
      },
    ])
    expect(
      buildDesktopClasses(snapshot([recurring]), new Date("2026-12-01T09:00:00+08:00"))
    ).toEqual([])
  })

  it("keeps the earliest 100 classes when the native menu limit is exceeded", () => {
    const entries = Array.from({ length: 101 }, (_, i): ScheduleEntry => ({
      ...recurring,
      id: `course-${i}`,
      title: `Course ${i}`,
      time: { startMinute: 540 + i, endMinute: 541 + i },
    })).reverse()
    const result = buildDesktopClasses(snapshot(entries), new Date("2026-12-01T08:00:00+08:00"))
    expect(result.map(({ name }) => name)).toEqual(
      Array.from({ length: 100 }, (_, i) => `Course ${i}`)
    )
  })
})
