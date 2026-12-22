import type { GPAStats, Grade } from "@orahako/academic-sdk"
import { defineStore, type StoreInstance } from "@orahako/sdk"

export const ALL_TERM = "__all__"

type GradesSortMode = "default" | "asc" | "desc"

export interface GradesViewState {
  readonly term: string
  readonly sortMode: GradesSortMode
  readonly filterDrawerOpen: boolean
}

export const gradesViewStore = defineStore({
  init: (): GradesViewState => ({ term: ALL_TERM, sortMode: "default", filterDrawerOpen: false }),
  actions: {
    setTerm(ctx, term: string) {
      ctx.set((prev) => (prev.term === term ? prev : { ...prev, term }))
    },
    setDefaultTerm(ctx, term: string) {
      if (term !== ALL_TERM) {
        ctx.set((prev) => (prev.term === ALL_TERM ? { ...prev, term } : prev))
      }
    },
    setSortMode(ctx, sortMode: GradesSortMode) {
      ctx.set((prev) => (prev.sortMode === sortMode ? prev : { ...prev, sortMode }))
    },
    cycleSort(ctx) {
      ctx.set((prev) => ({
        ...prev,
        sortMode:
          prev.sortMode === "default" ? "desc" : prev.sortMode === "desc" ? "asc" : "default",
      }))
    },
    setFilterDrawerOpen(ctx, filterDrawerOpen: boolean) {
      ctx.set((prev) =>
        prev.filterDrawerOpen === filterDrawerOpen ? prev : { ...prev, filterDrawerOpen }
      )
    },
    reset(ctx) {
      ctx.reset()
    },
  },
})

export type GradesViewStoreInstance = StoreInstance<
  GradesViewState,
  typeof gradesViewStore.spec.actions
>

export const ANONYMOUS_GRADE_USER = "__anonymous__"

export function normalizeGradeUser(username: string | null | undefined): string {
  const trimmed = username?.trim()
  return trimmed ? trimmed : ANONYMOUS_GRADE_USER
}

export function gradeKey(grade: {
  readonly courseName: string
  readonly courseCode?: string
  readonly semester?: string
}): string {
  return `${grade.semester ?? ""}|${grade.courseCode ?? ""}|${grade.courseName}`
}

const UNRELEASED_GRADE_TEXTS: Record<string, true> = {
  未出分: true,
  未发布: true,
}

export function isGradeScored(grade: {
  readonly score?: string
  readonly gradeLevel?: string
}): boolean {
  const score = grade.score?.trim()
  const gradeLevel = grade.gradeLevel?.trim()
  if (
    (score && UNRELEASED_GRADE_TEXTS[score]) ||
    (gradeLevel && UNRELEASED_GRADE_TEXTS[gradeLevel])
  ) {
    return false
  }
  return Boolean(score || gradeLevel)
}

export interface PendingGrade {
  readonly key: string
  readonly courseName: string
  readonly semester?: string
  readonly score?: string
  readonly numericScore?: number
  readonly gradeLevel?: string
  readonly credit?: string
  readonly isPass: boolean
}

export function toPendingGrade(grade: Grade): PendingGrade {
  return {
    key: gradeKey(grade),
    courseName: grade.courseName,
    semester: grade.semester,
    score: grade.score,
    numericScore: grade.numericScore,
    gradeLevel: grade.gradeLevel,
    credit: grade.credit,
    isPass: grade.isPass,
  }
}

export type GpaDisplayMode = "initial" | "highest"

function parseGpaNumber(numericValue: number | undefined, rawText?: string): number | null {
  if (typeof numericValue === "number" && Number.isFinite(numericValue)) {
    return numericValue
  }
  if (!rawText) return null
  const parsed = Number.parseFloat(rawText)
  return Number.isNaN(parsed) ? null : parsed
}

export function resolvePrimaryGpa(
  gpa: GPAStats | undefined,
  mode: GpaDisplayMode = "initial"
): {
  readonly numeric: number | null
  readonly text: string | undefined
  readonly mode: GpaDisplayMode
} {
  const highestNumeric = parseGpaNumber(gpa?.numericGpaHighest, gpa?.gpaHighest)
  const highestText =
    gpa?.gpaHighest ?? (highestNumeric !== null ? String(highestNumeric) : undefined)
  if (mode === "highest" && (highestNumeric !== null || highestText !== undefined)) {
    return { numeric: highestNumeric, text: highestText, mode: "highest" }
  }
  const initialNumeric = parseGpaNumber(gpa?.numericGpaInitial, gpa?.gpaInitial)
  const initialText =
    gpa?.gpaInitial ?? (initialNumeric !== null ? String(initialNumeric) : undefined)
  return { numeric: initialNumeric, text: initialText, mode: "initial" }
}

export interface GradesSettingsState {
  readonly gpaVisible: boolean
  readonly gpaDisplayMode: GpaDisplayMode
  readonly gradeGachaEnabled: boolean
}

export const gradesSettingsStore = defineStore({
  init: (): GradesSettingsState => ({
    gpaVisible: false,
    gpaDisplayMode: "initial",
    gradeGachaEnabled: true,
  }),
  persist: {
    key: "grades-settings",
    mode: "local",
    version: 1,
  },
  actions: {
    setGpaVisible(ctx, gpaVisible: boolean) {
      ctx.set((prev) => (prev.gpaVisible === gpaVisible ? prev : { ...prev, gpaVisible }))
    },
    toggleGpaVisible(ctx) {
      ctx.set((prev) => ({ ...prev, gpaVisible: !prev.gpaVisible }))
    },
    setGpaDisplayMode(ctx, gpaDisplayMode: GpaDisplayMode) {
      ctx.set((prev) =>
        prev.gpaDisplayMode === gpaDisplayMode ? prev : { ...prev, gpaDisplayMode }
      )
    },
    setGradeGachaEnabled(ctx, gradeGachaEnabled: boolean) {
      ctx.set((prev) =>
        prev.gradeGachaEnabled === gradeGachaEnabled ? prev : { ...prev, gradeGachaEnabled }
      )
    },
  },
})

export type GradesSettingsStoreInstance = StoreInstance<
  GradesSettingsState,
  typeof gradesSettingsStore.spec.actions
>

export interface GradeGachaState {
  readonly revealedByUser: Readonly<Record<string, readonly string[]>>
  readonly pendingByUser: Readonly<Record<string, readonly PendingGrade[]>>
  readonly revealedGpaByUser: Readonly<Record<string, GPAStats>>
}

function uniqueStrings(values: Iterable<string>): string[] {
  return Array.from(new Set(values))
}

function areGpaStatsEqual(left: GPAStats | undefined, right: GPAStats | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const leftKeys = Object.keys(left) as (keyof GPAStats)[]
  const rightKeys = Object.keys(right) as (keyof GPAStats)[]
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.is(left[key], right[key])) return false
  }
  return true
}

export function deriveEffectivePending(
  state: GradeGachaState,
  username: string | null | undefined,
  grades: readonly Grade[],
  gachaEnabled: boolean,
  gachaHydrated: boolean
): readonly PendingGrade[] {
  if (!gachaEnabled) return []
  const user = normalizeGradeUser(username)
  const existingPending = state.pendingByUser[user] ?? []
  if (!gachaHydrated) return existingPending
  const hasBaseline = Object.prototype.hasOwnProperty.call(state.revealedByUser, user)
  if (!hasBaseline) return existingPending

  const revealedSet = new Set(state.revealedByUser[user] ?? [])
  const pendingSet = new Set(existingPending.map((item) => item.key))
  let additions: PendingGrade[] | null = null

  for (const grade of grades) {
    if (!isGradeScored(grade)) continue
    const key = gradeKey(grade)
    if (revealedSet.has(key) || pendingSet.has(key)) continue
    if (!additions) additions = []
    additions.push(toPendingGrade(grade))
    pendingSet.add(key)
  }

  return additions ? [...existingPending, ...additions] : existingPending
}

export interface ResolveDisplayedGpaInput {
  readonly liveGpa: GPAStats | undefined
  readonly revealedGpa: GPAStats | undefined
  readonly gachaEnabled: boolean
  readonly gachaHydrated: boolean
  readonly hasBaseline: boolean
  readonly hasUnrevealedGrades: boolean
  readonly gradesPending: boolean
}

export function shouldFreezeDisplayedGpa(
  input: Omit<ResolveDisplayedGpaInput, "liveGpa" | "revealedGpa">
): boolean {
  if (!input.gachaEnabled) return false
  if (!input.gachaHydrated) return true
  if (input.hasUnrevealedGrades) return true
  if (input.hasBaseline && input.gradesPending) return true
  return false
}

export function resolveDisplayedGpa(input: ResolveDisplayedGpaInput): GPAStats | undefined {
  if (!shouldFreezeDisplayedGpa(input)) {
    return input.liveGpa
  }
  if (input.revealedGpa !== undefined) {
    return input.revealedGpa
  }
  if (!input.gachaHydrated || input.hasUnrevealedGrades) {
    return undefined
  }
  return input.liveGpa
}

export const gradeGachaStore = defineStore({
  init: (): GradeGachaState => ({
    revealedByUser: {},
    pendingByUser: {},
    revealedGpaByUser: {},
  }),
  persist: {
    key: "grade-gacha",
    mode: "local",
    version: 1,
  },
  actions: {
    seedBaseline(ctx, username: string | null | undefined, grades: readonly Grade[]) {
      const user = normalizeGradeUser(username)
      const keys = uniqueStrings(grades.filter(isGradeScored).map(gradeKey))
      ctx.set((prev) => ({
        ...prev,
        revealedByUser: {
          ...prev.revealedByUser,
          [user]: keys,
        },
        pendingByUser: {
          ...prev.pendingByUser,
          [user]: [],
        },
      }))
    },

    stageGrades(
      ctx,
      username: string | null | undefined,
      grades: readonly Grade[],
      gachaEnabled: boolean
    ) {
      const user = normalizeGradeUser(username)
      ctx.set((prev) => {
        const hasBaseline = Object.prototype.hasOwnProperty.call(prev.revealedByUser, user)
        const existingRevealed = prev.revealedByUser[user] ?? []
        const existingPending = prev.pendingByUser[user] ?? []
        const scored = grades.filter(isGradeScored)

        if (!gachaEnabled) {
          if (existingPending.length > 0) return prev
          const mergedKeys = uniqueStrings([...existingRevealed, ...scored.map(gradeKey)])
          if (
            hasBaseline &&
            mergedKeys.length === existingRevealed.length &&
            mergedKeys.every((k, idx) => k === existingRevealed[idx])
          ) {
            return prev
          }
          return {
            ...prev,
            revealedByUser: {
              ...prev.revealedByUser,
              [user]: mergedKeys,
            },
          }
        }

        if (!hasBaseline && existingPending.length === 0) {
          return {
            ...prev,
            revealedByUser: {
              ...prev.revealedByUser,
              [user]: uniqueStrings(scored.map(gradeKey)),
            },
            pendingByUser: {
              ...prev.pendingByUser,
              [user]: [],
            },
          }
        }

        const revealedSet = new Set(existingRevealed)
        const stagedSet = new Set(existingPending.map((item) => item.key))
        const additions: PendingGrade[] = []

        for (const grade of scored) {
          const key = gradeKey(grade)
          if (revealedSet.has(key) || stagedSet.has(key)) continue
          additions.push(toPendingGrade(grade))
          stagedSet.add(key)
        }

        if (additions.length === 0) return prev
        return {
          ...prev,
          pendingByUser: {
            ...prev.pendingByUser,
            [user]: [...existingPending, ...additions],
          },
        }
      })
    },

    syncRevealedGpa(ctx, username: string | null | undefined, gpa: GPAStats | undefined) {
      if (!gpa) return
      const user = normalizeGradeUser(username)
      ctx.set((prev) => {
        if (areGpaStatsEqual(prev.revealedGpaByUser[user], gpa)) return prev
        return {
          ...prev,
          revealedGpaByUser: {
            ...prev.revealedGpaByUser,
            [user]: gpa,
          },
        }
      })
    },

    revealKeys(ctx, username: string | null | undefined, keys: readonly string[]) {
      if (keys.length === 0) return
      const user = normalizeGradeUser(username)
      const toReveal = new Set(keys)
      ctx.set((prev) => {
        const existingRevealed = prev.revealedByUser[user] ?? []
        const existingPending = prev.pendingByUser[user] ?? []
        const nextRevealed = uniqueStrings([...existingRevealed, ...keys])
        const nextPending = existingPending.filter((item) => !toReveal.has(item.key))
        return {
          ...prev,
          revealedByUser: {
            ...prev.revealedByUser,
            [user]: nextRevealed,
          },
          pendingByUser: {
            ...prev.pendingByUser,
            [user]: nextPending,
          },
        }
      })
    },

    commitPending(
      ctx,
      username: string | null | undefined,
      gpa?: GPAStats,
      extraKeys?: readonly string[]
    ) {
      const user = normalizeGradeUser(username)
      ctx.set((prev) => {
        const existingPending = prev.pendingByUser[user] ?? []
        const keysToReveal = [...existingPending.map((item) => item.key), ...(extraKeys ?? [])]
        const gpaChanged = gpa !== undefined && !areGpaStatsEqual(prev.revealedGpaByUser[user], gpa)
        if (keysToReveal.length === 0 && !gpaChanged) return prev
        const existingRevealed = prev.revealedByUser[user] ?? []
        const nextRevealed =
          keysToReveal.length > 0
            ? uniqueStrings([...existingRevealed, ...keysToReveal])
            : existingRevealed
        return {
          revealedByUser: {
            ...prev.revealedByUser,
            [user]: nextRevealed,
          },
          pendingByUser: {
            ...prev.pendingByUser,
            [user]: [],
          },
          revealedGpaByUser: gpaChanged
            ? {
                ...prev.revealedGpaByUser,
                [user]: gpa,
              }
            : prev.revealedGpaByUser,
        }
      })
    },

    clearUser(ctx, username: string | null | undefined) {
      const user = normalizeGradeUser(username)
      ctx.set((prev) => {
        if (
          !Object.prototype.hasOwnProperty.call(prev.revealedByUser, user) &&
          !Object.prototype.hasOwnProperty.call(prev.pendingByUser, user) &&
          !Object.prototype.hasOwnProperty.call(prev.revealedGpaByUser, user)
        ) {
          return prev
        }
        const nextRevealed = { ...prev.revealedByUser }
        const nextPending = { ...prev.pendingByUser }
        const nextRevealedGpa = { ...prev.revealedGpaByUser }
        delete nextRevealed[user]
        delete nextPending[user]
        delete nextRevealedGpa[user]
        return {
          revealedByUser: nextRevealed,
          pendingByUser: nextPending,
          revealedGpaByUser: nextRevealedGpa,
        }
      })
    },
  },
})

export type GradeGachaStoreInstance = StoreInstance<
  GradeGachaState,
  typeof gradeGachaStore.spec.actions
>
