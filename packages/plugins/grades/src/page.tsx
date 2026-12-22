import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, Dices, Search } from "lucide-react"
import { toast } from "sonner"
import type {
  CurrentWeek,
  GPAStats,
  Grade,
  GradeAnalyticsQueryOptions,
  GradeDistribution,
  GradeRanking,
  GradeStatistics,
  ProviderRuntimeSnapshot,
  QuerySnapshot,
  SessionSnapshot,
} from "@orahako/academic-sdk"
import type {
  DerivedComponentProps,
  HapticEffect,
  ObservableSource,
  SlotComponent,
} from "@orahako/sdk"
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldGroup,
  FieldLabel,
  FilterDrawer,
  GroupedList,
  Input,
  ResponsiveModal,
  ResponsiveModalBody,
  ResponsiveModalContent,
  ResponsiveModalDescription,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
  ResponsiveSelect,
  SectionCard,
  Skeleton,
  Spinner,
  ToggleGroup,
  ToggleGroupItem,
  useIsMobile,
} from "@orahako/ui-primitives"
import type { GradesDictionary } from "./dictionary"
import { GpaSummary } from "./gpa-summary"
import { GradeGachaModal } from "./grade-gacha"
import {
  ALL_TERM,
  deriveEffectivePending,
  gradeKey,
  isGradeScored,
  normalizeGradeUser,
  resolveDisplayedGpa,
  shouldFreezeDisplayedGpa,
  toPendingGrade,
  type GradeGachaState,
  type GradesSettingsStoreInstance,
  type GradesViewState,
  type GradesViewStoreInstance,
  type PendingGrade,
} from "./store"

const ALL_COURSE_TYPE = "__all_type__"

function numericValue(value: number | undefined, fallback?: string): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  const text = fallback?.trim()
  if (!text) return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : undefined
}

function scorePercentOf(grade: Grade): number | undefined {
  if (!isGradeScored(grade)) return undefined
  const score = numericValue(grade.numericScore, grade.score)
  if (score === undefined) return undefined
  return Math.max(0, Math.min(100, score))
}

export interface GradeAnalyticsResult {
  readonly statistics: GradeStatistics | null
  readonly distribution: GradeDistribution[] | null
  readonly ranking: GradeRanking | null
}

export interface GradesPageInject {
  readonly hooks: {
    readonly session: ObservableSource<SessionSnapshot>
    readonly provider: ObservableSource<ProviderRuntimeSnapshot>
    readonly grades: ObservableSource<QuerySnapshot<Grade[]>>
    readonly gpa: ObservableSource<QuerySnapshot<GPAStats>>
    readonly currentWeek: ObservableSource<QuerySnapshot<CurrentWeek>>
    readonly gacha: ObservableSource<GradeGachaState>
    readonly gachaHydrated: ObservableSource<boolean>
    readonly view: ObservableSource<GradesViewState>
  }
  readonly viewActions: GradesViewStoreInstance["actions"]
  readonly performHaptic: (effect: HapticEffect) => void
  readonly searchByCourseName: (courseName: string) => Promise<void>
  readonly fetchGradeAnalytics: (
    params: GradeAnalyticsQueryOptions
  ) => Promise<GradeAnalyticsResult>
  readonly stageGachaGrades: (
    username: string | null | undefined,
    grades: readonly Grade[],
    gachaEnabled: boolean
  ) => void
  readonly syncRevealedGpa: (username: string | null | undefined, gpa: GPAStats | undefined) => void
  readonly commitGachaPending: (
    username: string | null | undefined,
    gpa?: GPAStats,
    extraKeys?: readonly string[]
  ) => void
}

export type GradesPageProps = DerivedComponentProps<
  Record<string, never>,
  GradesDictionary,
  undefined,
  GradesSettingsStoreInstance,
  GradesPageInject
>

export const GradesPage: SlotComponent<GradesPageProps> = (props) => {
  const { t, useStore, actions } = props
  const session = props.useSession()
  const providerSnap = props.useProvider()
  const gradesQuery = props.useGrades()
  const gpaQuery = props.useGpa()
  const currentWeekQuery = props.useCurrentWeek()
  const gachaState = props.useGacha()
  const gachaHydrated = props.useGachaHydrated()

  const gpaVisible = useStore((s) => s.gpaVisible)
  const gpaDisplayMode = useStore((s) => s.gpaDisplayMode)
  const gachaEnabled = useStore((s) => s.gradeGachaEnabled)
  const isMobile = useIsMobile()

  const { term, sortMode, filterDrawerOpen } = props.useView()
  const { setTerm, setDefaultTerm, setSortMode, setFilterDrawerOpen, reset } = props.viewActions
  const [courseType, setCourseType] = useState(ALL_COURSE_TYPE)
  const [courseName, setCourseName] = useState("")
  const [queriedCourseName, setQueriedCourseName] = useState("")
  const [selectedGrade, setSelectedGrade] = useState<Grade | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [statsLoading, setStatsLoading] = useState(false)
  const [statsResult, setStatsResult] = useState<GradeStatistics | null>(null)
  const [distributionResult, setDistributionResult] = useState<GradeDistribution[] | null>(null)
  const [rankingResult, setRankingResult] = useState<GradeRanking | null>(null)
  const [statsError, setStatsError] = useState<string | null>(null)
  const [statsScope, setStatsScope] = useState<"class" | "course">("class")
  const [playItems, setPlayItems] = useState<PendingGrade[] | null>(null)
  const didAutoSelectTerm = useRef(false)

  useEffect(() => {
    return () => {
      didAutoSelectTerm.current = false
      reset()
    }
  }, [reset])

  const activeGradesSlice = providerSnap.provider?.slices.grades
  const gpaScale = activeGradesSlice?.gpaScale
  const gradeScale = activeGradesSlice?.gradeScale
  const supportsAnalytics = Boolean(
    activeGradesSlice?.getGradeStatistics ||
    activeGradesSlice?.getGradeDistribution ||
    activeGradesSlice?.getGradeRanking
  )

  const grades = useMemo(() => gradesQuery.data ?? [], [gradesQuery.data])
  const loading = gradesQuery.isLoading || gradesQuery.isRefreshing

  const activeUser = normalizeGradeUser(session.username)
  const hasBaseline = Object.prototype.hasOwnProperty.call(gachaState.revealedByUser, activeUser)
  const gachaPending = useMemo(
    () => deriveEffectivePending(gachaState, session.username, grades, gachaEnabled, gachaHydrated),
    [gachaState, session.username, grades, gachaEnabled, gachaHydrated]
  )
  const gachaOpen = gachaEnabled && gachaPending.length > 0
  const gradesPending =
    gradesQuery.isLoading ||
    gradesQuery.isRefreshing ||
    (gradesQuery.data === undefined && gradesQuery.error === null)
  const freezeGpa = shouldFreezeDisplayedGpa({
    gachaEnabled,
    gachaHydrated,
    hasBaseline,
    hasUnrevealedGrades: gachaPending.length > 0,
    gradesPending,
  })
  const displayedGpa = resolveDisplayedGpa({
    liveGpa: gpaQuery.data,
    revealedGpa: gachaState.revealedGpaByUser[activeUser],
    gachaEnabled,
    gachaHydrated,
    hasBaseline,
    hasUnrevealedGrades: gachaPending.length > 0,
    gradesPending,
  })

  const { stageGachaGrades, syncRevealedGpa } = props
  useEffect(() => {
    if (!gachaHydrated || gradesQuery.data === undefined || queriedCourseName) return
    stageGachaGrades(session.username, gradesQuery.data, gachaEnabled)
  }, [
    gradesQuery.data,
    gachaHydrated,
    gachaEnabled,
    queriedCourseName,
    session.username,
    stageGachaGrades,
  ])

  useEffect(() => {
    if (!gachaHydrated || !gpaQuery.data || freezeGpa) return
    syncRevealedGpa(session.username, gpaQuery.data)
  }, [gachaHydrated, gpaQuery.data, freezeGpa, session.username, syncRevealedGpa])

  const pendingKeys = useMemo(() => new Set(gachaPending.map((item) => item.key)), [gachaPending])

  const displayGrades = useMemo(
    () =>
      gachaEnabled && gachaPending.length > 0
        ? grades.filter((grade) => !pendingKeys.has(gradeKey(grade)))
        : grades,
    [grades, gachaEnabled, gachaPending.length, pendingKeys]
  )

  const scoredGrades = useMemo(() => displayGrades.filter(isGradeScored), [displayGrades])

  function handlePlayDraw(): void {
    setFilterDrawerOpen(false)
    const count = 1 + (Math.random() < 0.35 ? 1 : 0) + (Math.random() < 0.15 ? 1 : 0)
    const pool = [...scoredGrades]
    const picks: PendingGrade[] = []
    while (picks.length < count && pool.length > 0) {
      const [picked] = pool.splice(Math.floor(Math.random() * pool.length), 1)
      if (picked) {
        picks.push(toPendingGrade(picked))
      }
    }
    if (picks.length > 0) {
      props.performHaptic("gestureStart")
      setPlayItems(picks)
    }
  }

  const terms = useMemo(
    () =>
      Array.from(
        new Set(
          displayGrades.map((grade) => grade.semester).filter((sem): sem is string => Boolean(sem))
        )
      ).sort(),
    [displayGrades]
  )

  const courseTypes = useMemo(
    () =>
      Array.from(
        new Set(
          displayGrades
            .map((grade) => grade.courseType)
            .filter((item): item is string => Boolean(item))
        )
      ).sort(),
    [displayGrades]
  )

  useEffect(() => {
    const errors = [gradesQuery.error, gpaQuery.error, currentWeekQuery.error].filter(Boolean)
    if (errors.length === 0) return
    toast.error(errors[0]?.message || t("updating"))
  }, [gradesQuery.error, gpaQuery.error, currentWeekQuery.error, t])

  useEffect(() => {
    const sem = currentWeekQuery.data?.semester
    if (sem) setDefaultTerm(sem)
  }, [currentWeekQuery.data, setDefaultTerm])

  useEffect(() => {
    if (terms.length > 0 && term === ALL_TERM && !didAutoSelectTerm.current) {
      didAutoSelectTerm.current = true
      const latest = terms[terms.length - 1]
      if (latest) setTerm(latest)
    }
  }, [terms, term, setTerm])

  async function handleSearch(): Promise<void> {
    const nextCourseName = courseName.trim()
    setQueriedCourseName(nextCourseName)
    await props.searchByCourseName(nextCourseName)
  }

  async function fetchStatsForScope(grade: Grade, scope: "class" | "course"): Promise<void> {
    setStatsResult(null)
    setDistributionResult(null)
    setRankingResult(null)
    setStatsError(null)

    const params: GradeAnalyticsQueryOptions = {
      semester: grade.semester || undefined,
      classId: scope === "class" ? grade.classId?.trim() : undefined,
      courseCode: scope === "course" ? grade.courseCode?.trim() : undefined,
    }

    setStatsLoading(true)
    try {
      const result = await props.fetchGradeAnalytics(params)
      setStatsResult(result.statistics)
      setDistributionResult(result.distribution)
      setRankingResult(result.ranking)
      if (!result.statistics && !result.distribution && !result.ranking) {
        setStatsError(t("grades.stats.loadFailed"))
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : ""
      setStatsError(message || t("grades.stats.loadFailed"))
    } finally {
      setStatsLoading(false)
    }
  }

  async function handleOpenGradeDetail(grade: Grade): Promise<void> {
    setSelectedGrade(grade)
    setDetailOpen(true)
    setStatsResult(null)
    setDistributionResult(null)
    setRankingResult(null)
    setStatsError(null)

    if (!supportsAnalytics) return

    const hasClass = Boolean(grade.classId?.trim())
    const hasCourse = Boolean(grade.courseCode?.trim())
    if (!hasClass && !hasCourse) {
      setStatsError(t("grades.stats.noClassOrCourse"))
      return
    }

    const initialScope: "class" | "course" = hasClass ? "class" : "course"
    setStatsScope(initialScope)
    await fetchStatsForScope(grade, initialScope)
  }

  async function handleScopeChange(scope: "class" | "course"): Promise<void> {
    if (!selectedGrade || scope === statsScope) return
    setStatsScope(scope)
    await fetchStatsForScope(selectedGrade, scope)
  }

  const filtered = useMemo(() => {
    return displayGrades.filter((grade) => {
      if (term !== ALL_TERM && grade.semester !== term) return false
      if (courseType !== ALL_COURSE_TYPE && grade.courseType !== courseType) return false
      return true
    })
  }, [displayGrades, term, courseType])

  const sorted = useMemo(() => {
    if (sortMode === "default") return filtered
    return [...filtered].sort((left, right) => {
      const scoreLeft = numericValue(left.numericScore, left.score)
      const scoreRight = numericValue(right.numericScore, right.score)
      const validLeft = scoreLeft !== undefined
      const validRight = scoreRight !== undefined
      if (!validLeft && !validRight) return 0
      if (!validLeft) return 1
      if (!validRight) return -1
      return sortMode === "asc" ? scoreLeft - scoreRight : scoreRight - scoreLeft
    })
  }, [filtered, sortMode])

  const termWeightedGpa = useMemo(() => {
    if (term === ALL_TERM) return null
    let totalWeightedPoints = 0
    let totalCredits = 0
    for (const grade of filtered) {
      if (!grade.isMajor || (grade.isRetake && grade.isRetake !== "正考")) continue
      const gp = numericValue(grade.numericGradePoint, grade.gradePoint)
      const cr = numericValue(grade.numericCredit, grade.credit)
      if (gp !== undefined && cr !== undefined && cr > 0) {
        const weight = grade.isDegreeCourse ? 1.2 : 1
        totalWeightedPoints += gp * cr * weight
        totalCredits += cr * weight
      }
    }
    if (totalCredits === 0) return null
    return (totalWeightedPoints / totalCredits).toFixed(4)
  }, [filtered, term])

  const mobileGroups = useMemo(() => {
    if (sorted.length === 0) return []
    if (sortMode !== "default" || term !== ALL_TERM) {
      return [
        {
          key: term === ALL_TERM ? "all" : term,
          title: term === ALL_TERM ? t("grades.allTerms") : term,
          items: sorted,
        },
      ]
    }
    const grouped = new Map<string, Grade[]>()
    for (const grade of sorted) {
      const key = grade.semester || t("grades.allTerms")
      const bucket = grouped.get(key)
      if (bucket) bucket.push(grade)
      else grouped.set(key, [grade])
    }
    return Array.from(grouped.entries()).map(([key, items]) => ({
      key,
      title: key,
      items,
    }))
  }, [sorted, sortMode, term, t])

  const detailScorePercent = selectedGrade ? scorePercentOf(selectedGrade) : undefined

  if (loading && grades.length === 0) {
    return (
      <div className="flex flex-col gap-8">
        <Skeleton className="h-24" />
        <Skeleton className="h-12" />
        <Skeleton className="h-96" />
      </div>
    )
  }

  const renderFilterControls = (idPrefix: string) => (
    <FieldGroup className="flex flex-row flex-wrap items-end gap-3">
      <Field className="w-48">
        <FieldLabel>{t("grades.termLabel")}</FieldLabel>
        <ResponsiveSelect
          nested
          value={term}
          onValueChange={setTerm}
          placeholder={t("grades.allTerms")}
          title={t("grades.termLabel")}
          items={[
            { value: ALL_TERM, label: t("grades.allTerms") },
            ...terms.map((item) => ({ value: item, label: item })),
          ]}
        />
      </Field>
      {courseTypes.length > 0 && (
        <Field className="w-40">
          <FieldLabel>{t("grades.courseTypeLabel")}</FieldLabel>
          <ResponsiveSelect
            nested
            value={courseType}
            onValueChange={setCourseType}
            placeholder={t("grades.allCourseTypes")}
            title={t("grades.courseTypeLabel")}
            items={[
              { value: ALL_COURSE_TYPE, label: t("grades.allCourseTypes") },
              ...courseTypes.map((item) => ({ value: item, label: item })),
            ]}
          />
        </Field>
      )}
      <Field className="w-48">
        <FieldLabel htmlFor={`${idPrefix}-course-name`}>{t("grades.courseNameLabel")}</FieldLabel>
        <Input
          id={`${idPrefix}-course-name`}
          value={courseName}
          onChange={(event) => setCourseName(event.target.value)}
          placeholder={t("grades.courseNamePlaceholder")}
        />
      </Field>
      <Field>
        <FieldLabel>{t("grades.sortLabel")}</FieldLabel>
        <ToggleGroup
          type="single"
          value={sortMode}
          onValueChange={(val) => {
            if (val === "default" || val === "asc" || val === "desc") {
              setSortMode(val)
            }
          }}
          variant="outline"
          size="sm"
        >
          <ToggleGroupItem value="default" aria-label={t("grades.sortDefault")}>
            <ArrowUpDown className="size-4" />
          </ToggleGroupItem>
          <ToggleGroupItem value="asc" aria-label={t("grades.sortAsc")}>
            <ArrowUp className="size-4" />
          </ToggleGroupItem>
          <ToggleGroupItem value="desc" aria-label={t("grades.sortDesc")}>
            <ArrowDown className="size-4" />
          </ToggleGroupItem>
        </ToggleGroup>
      </Field>
      <div className="flex w-full gap-2 pt-1 md:w-auto md:pt-0 [&>button]:flex-1 md:[&>button]:flex-none">
        <Button
          type="button"
          onClick={() => {
            void handleSearch()
            setFilterDrawerOpen(false)
          }}
          disabled={loading}
        >
          {loading ? <Spinner data-icon="inline-start" /> : <Search data-icon="inline-start" />}
          {t("grades.search")}
        </Button>
        {gachaEnabled && scoredGrades.length > 0 && (
          <Button type="button" variant="outline" onClick={handlePlayDraw}>
            <Dices data-icon="inline-start" />
            {t("gacha.play")}
          </Button>
        )}
      </div>
    </FieldGroup>
  )

  return (
    <div data-page="grades" className="flex flex-col gap-5 md:gap-8">
      <GpaSummary
        gpa={displayedGpa}
        gpaScale={gpaScale}
        termWeightedGpa={termWeightedGpa}
        gpaVisible={gpaVisible}
        gpaDisplayMode={gpaDisplayMode}
        onSetGpaVisible={actions.setGpaVisible}
        t={t}
      />

      <Card className="hidden md:block">
        <CardHeader>
          <CardTitle>{t("grades.title")}</CardTitle>
          <CardDescription>{t("grades.description")}</CardDescription>
        </CardHeader>
        <CardContent>{renderFilterControls("grades-desktop")}</CardContent>
      </Card>

      {isMobile ? (
        sorted.length === 0 ? (
          <Card className="py-6">
            <CardContent className="text-center text-sm text-muted-foreground">
              {t("grades.table.noData")}
            </CardContent>
          </Card>
        ) : (
          <div className="flex flex-col gap-5">
            {mobileGroups.map((group) => (
              <SectionCard
                key={group.key}
                compact
                title={group.title}
                action={
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {group.items.length}
                  </span>
                }
                cardClassName="py-0"
                contentClassName="px-0 py-0.5"
              >
                <div className="flex flex-col">
                  {group.items.map((grade, index) => (
                    <div key={`${gradeKey(grade)}-${index}`}>
                      {index > 0 && <div className="mx-4 border-t border-border/60" />}
                      <button
                        type="button"
                        data-grade-card={grade.courseName}
                        onClick={() => void handleOpenGradeDetail(grade)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors active:bg-muted/60"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[15px] font-medium text-foreground">
                              {grade.courseName}
                            </span>
                            {grade.isDegreeCourse && (
                              <Badge
                                variant="secondary"
                                className="h-4 shrink-0 rounded-full px-1.5 text-[10px] font-normal"
                              >
                                {t("grades.degreeCourse")}
                              </Badge>
                            )}
                            {isGradeScored(grade) && !grade.isPass && (
                              <Badge
                                variant="destructive"
                                className="h-4 shrink-0 rounded-full px-1.5 text-[10px]"
                              >
                                {t("grades.table.fail")}
                              </Badge>
                            )}
                            {isGradeScored(grade) && grade.isPass && (
                              <span className="sr-only">{t("grades.table.pass")}</span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                            {grade.courseType && <span>{grade.courseType}</span>}
                            {grade.courseType && grade.credit && <span>·</span>}
                            {grade.credit && (
                              <span className="tabular-nums">
                                {t("grades.table.credit")} {grade.credit}
                              </span>
                            )}
                            {term === ALL_TERM && sortMode !== "default" && grade.semester && (
                              <>
                                <span>·</span>
                                <span>{grade.semester}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5">
                          <div className="flex items-baseline gap-1">
                            <span
                              className={
                                isGradeScored(grade) && !grade.isPass
                                  ? "text-lg leading-none font-bold text-destructive tabular-nums"
                                  : "text-lg leading-none font-bold text-foreground tabular-nums"
                              }
                            >
                              {grade.score || "-"}
                            </span>
                            {grade.gradeLevel && (
                              <span className="text-[11px] font-medium text-muted-foreground">
                                {grade.gradeLevel}
                              </span>
                            )}
                          </div>
                          {grade.gradePoint && (
                            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              GP {grade.gradePoint}
                            </span>
                          )}
                        </div>
                      </button>
                    </div>
                  ))}
                </div>
              </SectionCard>
            ))}
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {sorted.length === 0 ? (
            <p className="rounded-2xl bg-card p-6 text-center text-sm text-muted-foreground shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] md:col-span-2 dark:shadow-none dark:ring-foreground/10">
              {t("grades.table.noData")}
            </p>
          ) : (
            sorted.map((grade, index) => (
              <button
                key={`${gradeKey(grade)}-${index}`}
                type="button"
                data-grade-card={grade.courseName}
                onClick={() => void handleOpenGradeDetail(grade)}
                className="rounded-2xl bg-card p-3.5 text-left shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] transition-colors hover:bg-muted/50 active:bg-muted/70 dark:shadow-none dark:ring-foreground/10"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{grade.courseName}</span>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      {grade.semester && <span>{grade.semester}</span>}
                      {grade.courseType && (
                        <>
                          <span>·</span>
                          <span>{grade.courseType}</span>
                        </>
                      )}
                      {grade.credit && (
                        <>
                          <span>·</span>
                          <span>
                            {t("grades.table.credit")} {grade.credit}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-lg leading-none font-semibold tabular-nums">
                        {grade.score || "-"}
                      </span>
                      {grade.gradeLevel && (
                        <span className="text-xs font-medium text-muted-foreground">
                          {grade.gradeLevel}
                        </span>
                      )}
                    </div>
                    {grade.gradePoint && (
                      <span className="text-[10px] text-muted-foreground">
                        GP {grade.gradePoint}
                      </span>
                    )}
                    <div className="flex items-center gap-1">
                      {grade.isDegreeCourse && (
                        <Badge variant="secondary" className="text-[10px]">
                          {t("grades.degreeCourse")}
                        </Badge>
                      )}
                      {isGradeScored(grade) &&
                        (grade.isPass ? (
                          <Badge variant="default" className="text-[10px]">
                            {t("grades.table.pass")}
                          </Badge>
                        ) : (
                          <Badge variant="destructive" className="text-[10px]">
                            {t("grades.table.fail")}
                          </Badge>
                        ))}
                    </div>
                  </div>
                </div>
              </button>
            ))
          )}
        </div>
      )}

      <FilterDrawer
        open={filterDrawerOpen}
        onOpenChange={setFilterDrawerOpen}
        title={t("grades.title")}
        description={t("grades.description")}
      >
        {renderFilterControls("grades-drawer")}
      </FilterDrawer>

      <ResponsiveModal open={detailOpen} onOpenChange={setDetailOpen}>
        <ResponsiveModalContent className="sm:max-w-lg">
          <ResponsiveModalHeader>
            <div className="flex flex-col items-center gap-1 md:flex-row md:flex-wrap md:items-center md:gap-2 md:pr-8">
              <ResponsiveModalTitle>
                {selectedGrade?.courseName || t("grades.stats.title")}
              </ResponsiveModalTitle>
              {selectedGrade && (selectedGrade.courseType || selectedGrade.credit) && (
                <div
                  data-grade-detail-badges=""
                  className="flex flex-wrap items-center justify-center gap-1 pt-0.5 md:justify-start md:pt-0"
                >
                  {selectedGrade.courseType && (
                    <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                      {selectedGrade.courseType}
                    </Badge>
                  )}
                  {selectedGrade.credit && (
                    <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                      {t("grades.table.credit")} {selectedGrade.credit}
                    </Badge>
                  )}
                </div>
              )}
            </div>
            <ResponsiveModalDescription className="sr-only">
              {t("grades.stats.description")}
            </ResponsiveModalDescription>
          </ResponsiveModalHeader>
          <ResponsiveModalBody className="flex flex-col gap-4 pb-4">
            {selectedGrade && (
              <section data-grade-detail="">
                <GroupedList inset="none">
                  <div className="flex flex-col gap-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        {t("grades.table.score")}
                      </span>
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        {selectedGrade.isDegreeCourse && (
                          <Badge variant="secondary" className="text-[10px]">
                            {t("grades.degreeCourse")}
                          </Badge>
                        )}
                        {isGradeScored(selectedGrade) &&
                          (selectedGrade.isPass ? (
                            <Badge variant="default" className="text-[10px]">
                              {t("grades.table.pass")}
                            </Badge>
                          ) : (
                            <Badge variant="destructive" className="text-[10px]">
                              {t("grades.table.fail")}
                            </Badge>
                          ))}
                      </div>
                    </div>

                    <div className="flex items-baseline justify-between gap-4">
                      <div className="flex min-w-0 items-baseline gap-2">
                        <span
                          data-grade-detail-score=""
                          className="text-4xl leading-none font-semibold tracking-tight tabular-nums"
                        >
                          {selectedGrade.score || selectedGrade.gradeLevel || "-"}
                        </span>
                        {selectedGrade.score && selectedGrade.gradeLevel && (
                          <span className="text-base font-medium text-muted-foreground">
                            {selectedGrade.gradeLevel}
                          </span>
                        )}
                      </div>

                      {selectedGrade.gradePoint && (
                        <div
                          data-grade-detail-grade-point=""
                          className="flex shrink-0 items-baseline gap-1.5"
                        >
                          <span className="text-xs text-muted-foreground">
                            {t("grades.table.gradePoint")}
                          </span>
                          <span className="text-2xl leading-none font-semibold tabular-nums">
                            {selectedGrade.gradePoint}
                          </span>
                        </div>
                      )}
                    </div>

                    {detailScorePercent !== undefined && (
                      <div
                        aria-hidden="true"
                        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                      >
                        <div
                          className="h-full rounded-full bg-primary transition-[width] duration-300"
                          style={{ width: `${detailScorePercent}%` }}
                        />
                      </div>
                    )}
                  </div>
                </GroupedList>
              </section>
            )}

            {supportsAnalytics && selectedGrade && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-sm font-medium">{t("grades.stats.title")}</span>
                  <ToggleGroup
                    type="single"
                    size="sm"
                    variant="outline"
                    value={statsScope}
                    onValueChange={(val) => {
                      if (val === "class" || val === "course") {
                        void handleScopeChange(val)
                      }
                    }}
                    disabled={statsLoading}
                  >
                    <ToggleGroupItem value="class" disabled={!selectedGrade.classId?.trim()}>
                      {t("grades.stats.scopeClass")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="course" disabled={!selectedGrade.courseCode?.trim()}>
                      {t("grades.stats.scopeCourse")}
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>

                {statsError ? (
                  <p className="rounded-2xl bg-card p-4 text-center text-sm text-muted-foreground shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] dark:shadow-none dark:ring-foreground/10">
                    {statsError}
                  </p>
                ) : statsLoading ? (
                  <div className="flex flex-col gap-3">
                    <Skeleton className="h-20 rounded-2xl" />
                    <Skeleton className="h-32 rounded-2xl" />
                    <Skeleton className="h-20 rounded-2xl" />
                  </div>
                ) : (
                  <div className="flex flex-col gap-5">
                    <section className="flex flex-col gap-2">
                      <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                        {t("grades.stats.sectionStatistics")}
                      </h3>
                      {statsResult ? (
                        <Card className="py-3.5">
                          <CardContent className="grid grid-cols-3 divide-x divide-border/60 px-1">
                            <div className="flex flex-col gap-0.5 px-3">
                              <span className="text-[11px] text-muted-foreground">
                                {t("grades.stats.highest")}
                              </span>
                              <span className="text-lg font-bold tabular-nums">
                                {statsResult.highestScore?.toFixed(1) ?? "-"}
                              </span>
                            </div>
                            <div className="flex flex-col gap-0.5 px-3">
                              <span className="text-[11px] text-muted-foreground">
                                {t("grades.stats.lowest")}
                              </span>
                              <span className="text-lg font-bold tabular-nums">
                                {statsResult.lowestScore?.toFixed(1) ?? "-"}
                              </span>
                            </div>
                            <div className="flex flex-col gap-0.5 px-3">
                              <span className="text-[11px] text-muted-foreground">
                                {t("grades.stats.average")}
                              </span>
                              <span className="text-lg font-bold tabular-nums">
                                {statsResult.averageScore?.toFixed(1) ?? "-"}
                              </span>
                            </div>
                          </CardContent>
                        </Card>
                      ) : (
                        <p className="px-1 text-xs text-muted-foreground">
                          {t("grades.stats.noData")}
                        </p>
                      )}
                    </section>

                    <section className="flex flex-col gap-2">
                      <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                        {t("grades.stats.sectionDistribution")}
                      </h3>
                      {distributionResult && distributionResult.length > 0 ? (
                        <Card className="py-3.5">
                          <CardContent className="flex flex-col gap-2 px-4">
                            {(() => {
                              const maxCount = Math.max(
                                ...distributionResult.map((entry) => entry.count || 0),
                                1
                              )
                              return distributionResult.map((entry, idx) => {
                                const pct = ((entry.count || 0) / maxCount) * 100
                                return (
                                  <div key={idx} className="flex items-center gap-3 text-xs">
                                    <span className="w-14 shrink-0 truncate text-muted-foreground">
                                      {entry.levelName || entry.levelCode || "-"}
                                    </span>
                                    <div className="relative flex-1">
                                      <div className="h-5 w-full overflow-hidden rounded-md bg-muted/70">
                                        <div
                                          className="h-full rounded-md bg-primary/75"
                                          style={{ width: `${pct}%` }}
                                        />
                                      </div>
                                    </div>
                                    <span className="w-12 shrink-0 text-right text-muted-foreground tabular-nums">
                                      {t("grades.stats.count", { count: entry.count })}
                                    </span>
                                  </div>
                                )
                              })
                            })()}
                          </CardContent>
                        </Card>
                      ) : (
                        <p className="px-1 text-xs text-muted-foreground">
                          {t("grades.stats.noData")}
                        </p>
                      )}
                    </section>

                    <section className="flex flex-col gap-2">
                      <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                        {t("grades.stats.sectionRanking")}
                      </h3>
                      {rankingResult ? (
                        <Card className="py-3.5">
                          <CardContent className="grid grid-cols-2 divide-x divide-border/60 px-1">
                            <div className="flex flex-col gap-0.5 px-3">
                              <span className="text-[11px] text-muted-foreground">
                                {t("grades.stats.myScore")}
                              </span>
                              <span className="text-lg font-bold tabular-nums">
                                {rankingResult.score?.toFixed(1) ?? "-"}
                              </span>
                            </div>
                            <div className="flex flex-col gap-0.5 px-3">
                              <span className="text-[11px] text-muted-foreground">
                                {t("grades.stats.rank")}
                              </span>
                              <span className="text-lg font-bold tabular-nums">
                                {t("grades.stats.rankFormat", {
                                  rank: rankingResult.rank,
                                  total: rankingResult.total,
                                })}
                              </span>
                            </div>
                          </CardContent>
                        </Card>
                      ) : (
                        <p className="px-1 text-xs text-muted-foreground">
                          {t("grades.stats.noData")}
                        </p>
                      )}
                    </section>
                  </div>
                )}
              </>
            )}
          </ResponsiveModalBody>
        </ResponsiveModalContent>
      </ResponsiveModal>

      {gachaOpen && (
        <GradeGachaModal
          open={gachaOpen}
          pending={gachaPending}
          gradeScale={gradeScale}
          onCommit={() =>
            props.commitGachaPending(
              session.username,
              gpaQuery.data,
              gachaPending.map((item) => item.key)
            )
          }
          onClose={() => {}}
          performHaptic={props.performHaptic}
          t={t}
        />
      )}
      {playItems !== null && (
        <GradeGachaModal
          open
          pending={playItems}
          gradeScale={gradeScale}
          isPlay
          onClose={() => setPlayItems(null)}
          performHaptic={props.performHaptic}
          t={t}
        />
      )}
    </div>
  )
}
