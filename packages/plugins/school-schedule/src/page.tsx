import { useDeferredValue, useMemo, useState, type ReactNode } from "react"
import { Search, Star } from "lucide-react"
import { ReadonlyScheduleView, type ScheduleLabels } from "@orahako/academic-kit"
import type {
  AcademicScheduleRules,
  ClassPeriod,
  ClassroomInfo,
  CodeItem,
  Course,
  CurrentWeek,
  MajorInfo,
  ProviderRuntimeSnapshot,
  QuerySnapshot,
  SchoolClassInfo,
  TermCalendar,
} from "@orahako/academic-sdk"
import type {
  DerivedComponentProps,
  ObservableSource,
  SlotComponent,
  Translator,
} from "@orahako/sdk"
import {
  Badge,
  Button,
  Card,
  CardContent,
  cn,
  EmptyState,
  Field,
  FieldLabel,
  GroupedList,
  Input,
  LoadingCards,
  ResponsiveSelect,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useErrorToast,
  useHaptics,
  useIsMobile,
  ValidatingList,
} from "@orahako/ui-primitives"
import { buildSchoolScheduleLabels, type SchoolScheduleDictionary } from "./dictionary"
import {
  FILTER_ALL,
  type SchoolScheduleFilterStoreInstance,
  type SchoolSchedulePrefsState,
  type SchoolScheduleTab,
  type SelectedClassroom,
  type SelectedSchoolClass,
} from "./store"

export interface SchoolSchedulePageInject {
  readonly setTab: (tab: SchoolScheduleTab) => void
  readonly setGrade: (grade: string) => void
  readonly setDepartment: (department: string) => void
  readonly setMajor: (major: string) => void
  readonly setCampus: (campus: string) => void
  readonly setBuilding: (building: string) => void
  readonly toggleFavoriteClass: (cls: SelectedSchoolClass) => void
  readonly toggleFavoriteRoom: (room: SelectedClassroom) => void
  readonly hooks: {
    readonly clockTick: ObservableSource<number>
    readonly provider: ObservableSource<ProviderRuntimeSnapshot>
    readonly prefs: ObservableSource<SchoolSchedulePrefsState>
    readonly currentWeek: ObservableSource<QuerySnapshot<CurrentWeek>>
    readonly termCalendar: ObservableSource<QuerySnapshot<TermCalendar>>
    readonly periods: ObservableSource<QuerySnapshot<ClassPeriod[]>>
    readonly gradeYears: ObservableSource<QuerySnapshot<CodeItem[]>>
    readonly departments: ObservableSource<QuerySnapshot<CodeItem[]>>
    readonly majors: ObservableSource<QuerySnapshot<MajorInfo[]>>
    readonly classes: ObservableSource<QuerySnapshot<SchoolClassInfo[]>>
    readonly classSchedule: ObservableSource<QuerySnapshot<Course[]>>
    readonly campuses: ObservableSource<QuerySnapshot<CodeItem[]>>
    readonly buildings: ObservableSource<QuerySnapshot<CodeItem[]>>
    readonly rooms: ObservableSource<QuerySnapshot<ClassroomInfo[]>>
    readonly roomSchedule: ObservableSource<QuerySnapshot<Course[]>>
  }
}

export type SchoolSchedulePageProps = DerivedComponentProps<
  Record<string, never>,
  SchoolScheduleDictionary,
  undefined,
  SchoolScheduleFilterStoreInstance,
  SchoolSchedulePageInject
>

function ClassRow({
  cls,
  isFavorite,
  grouped = false,
  t,
  onSelect,
  onToggleFavorite,
}: {
  readonly cls: SchoolClassInfo
  readonly isFavorite: boolean
  readonly grouped?: boolean
  readonly t: Translator<SchoolScheduleDictionary>
  readonly onSelect: (selected: SelectedSchoolClass) => void
  readonly onToggleFavorite: (selected: SelectedSchoolClass) => void
}): ReactNode {
  const unscheduled = cls.isScheduled === false
  const subtitle = [cls.gradeDisplay, cls.departmentDisplay, cls.majorDisplay]
    .filter(Boolean)
    .join(" · ")
  const performHaptic = useHaptics()
  const item: SelectedSchoolClass = {
    classId: cls.classId,
    className: cls.className,
    ...(subtitle ? { subtitle } : {}),
  }

  return (
    <div
      data-school-class-id={cls.classId}
      className={cn(
        "flex items-center justify-between gap-2 transition-colors",
        grouped
          ? "px-4 py-3 active:bg-muted/60"
          : "rounded-2xl bg-card px-3.5 py-3 shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] hover:bg-accent/35 dark:shadow-none dark:ring-foreground/10",
        unscheduled && "opacity-60"
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(item)}
        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{cls.className}</span>
          {subtitle && <span className="truncate text-xs text-muted-foreground">{subtitle}</span>}
        </div>
        <div className="flex shrink-0 gap-1">
          {unscheduled && <Badge variant="secondary">{t("unscheduled")}</Badge>}
          {cls.studentCount !== undefined && (
            <Badge variant="outline">{t("studentCount", { count: cls.studentCount })}</Badge>
          )}
        </div>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        onClick={() => {
          performHaptic(isFavorite ? "toggleOff" : "toggleOn")
          onToggleFavorite(item)
        }}
        aria-label={isFavorite ? t("favoriteRemove") : t("favoriteAdd")}
      >
        <Star
          className={cn(
            "size-4",
            isFavorite ? "fill-amber-400 text-amber-400" : "text-muted-foreground/70"
          )}
        />
      </Button>
    </div>
  )
}

function RoomRow({
  room,
  isFavorite,
  grouped = false,
  t,
  onSelect,
  onToggleFavorite,
}: {
  readonly room: ClassroomInfo
  readonly isFavorite: boolean
  readonly grouped?: boolean
  readonly t: Translator<SchoolScheduleDictionary>
  readonly onSelect: (selected: SelectedClassroom) => void
  readonly onToggleFavorite: (selected: SelectedClassroom) => void
}): ReactNode {
  const performHaptic = useHaptics()
  const unscheduled = room.isScheduled === false
  const subtitle = [room.campusDisplay, room.buildingDisplay, room.typeDisplay]
    .filter(Boolean)
    .join(" · ")
  const item: SelectedClassroom = {
    code: room.code,
    name: room.name,
    ...(subtitle ? { subtitle } : {}),
  }

  return (
    <div
      data-school-room-code={room.code}
      className={cn(
        "flex items-center justify-between gap-2 transition-colors",
        grouped
          ? "px-4 py-3 active:bg-muted/60"
          : "rounded-2xl bg-card px-3.5 py-3 shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] hover:bg-accent/35 dark:shadow-none dark:ring-foreground/10",
        unscheduled && "opacity-60"
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(item)}
        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{room.name}</span>
          {subtitle && <span className="truncate text-xs text-muted-foreground">{subtitle}</span>}
        </div>
        <div className="flex shrink-0 gap-1">
          {unscheduled && <Badge variant="secondary">{t("unscheduled")}</Badge>}
          {room.classSeats !== undefined && (
            <Badge variant="outline">{t("seats", { count: room.classSeats })}</Badge>
          )}
        </div>
      </button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="shrink-0"
        onClick={() => {
          performHaptic(isFavorite ? "toggleOff" : "toggleOn")
          onToggleFavorite(item)
        }}
        aria-label={isFavorite ? t("favoriteRemove") : t("favoriteAdd")}
      >
        <Star
          className={cn(
            "size-4",
            isFavorite ? "fill-amber-400 text-amber-400" : "text-muted-foreground/70"
          )}
        />
      </Button>
    </div>
  )
}

function isQueryPending<T>(query: QuerySnapshot<T>): boolean {
  return (
    query.isLoading ||
    (query.isRefreshing && query.data === undefined) ||
    (query.status === "idle" && query.data === undefined && query.error === null)
  )
}

function CourseScheduleView({
  title,
  subtitle,
  courses,
  isLoading,
  isFavorite,
  onToggleFavorite,
  snapshot,
  calendar,
  rawPeriods,
  clockTick,
  timeZone,
  scheduleRules,
  weekOverride,
  onWeekOverrideChange,
  onBack,
  t,
  labels,
}: {
  readonly title: string
  readonly subtitle?: string
  readonly courses: readonly Course[]
  readonly isLoading: boolean
  readonly isFavorite: boolean
  readonly onToggleFavorite: () => void
  readonly snapshot: CurrentWeek | null
  readonly calendar: TermCalendar | undefined
  readonly rawPeriods: readonly ClassPeriod[]
  readonly clockTick: number
  readonly timeZone?: string
  readonly scheduleRules?: AcademicScheduleRules
  readonly weekOverride: number | null
  readonly onWeekOverrideChange: (week: number | null) => void
  readonly onBack: () => void
  readonly t: Translator<SchoolScheduleDictionary>
  readonly labels: ScheduleLabels
}): ReactNode {
  const text = useMemo(
    () => ({
      backToList: t("backToList"),
      favoriteAdd: t("favoriteAdd"),
      favoriteRemove: t("favoriteRemove"),
      weekPrev: t("schedule.weekPrev"),
      weekNext: t("schedule.weekNext"),
      weekShort: (week: number) => t("schedule.weekShort", { week }),
      currentWeekBadge: (week: number) => t("schedule.currentWeekBadge", { week }),
      courseDetail: t("schedule.courseDetail"),
      teacher: t("schedule.teacher"),
      weeks: t("schedule.weeks"),
      sectionsLabel: t("schedule.sections"),
      sectionsRange: (start: number, end: number) => t("sections", { start, end }),
      classroom: t("schedule.classroom"),
    }),
    [t]
  )

  return (
    <ReadonlyScheduleView
      title={title}
      subtitle={subtitle}
      courses={courses}
      isLoading={isLoading}
      isFavorite={isFavorite}
      onToggleFavorite={onToggleFavorite}
      snapshot={snapshot}
      calendar={calendar}
      periods={rawPeriods}
      clockTick={clockTick}
      timeZone={timeZone}
      scheduleRules={scheduleRules}
      weekOverride={weekOverride}
      resetOverrideOnCurrentWeek
      onWeekOverrideChange={onWeekOverrideChange}
      onBack={onBack}
      labels={labels}
      text={text}
      loadingFallback={<LoadingCards />}
      emptyFallback={<EmptyState title={t("noCourses")} />}
      containerDataAttr="data-school-schedule-detail"
    />
  )
}

export const SchoolSchedulePage: SlotComponent<SchoolSchedulePageProps> = (props) => {
  const { t, useStore, actions } = props
  const clockTick = props.useClockTick()
  const providerSnap = props.useProvider()
  const prefs = props.usePrefs()
  const scheduleRules = providerSnap.provider?.slices.timetable?.scheduleRules
  const timeZone = providerSnap.provider?.timeZone ?? scheduleRules?.timeZone
  const currentWeekQuery = props.useCurrentWeek()
  const termCalendarQuery = props.useTermCalendar()
  const periodsQuery = props.usePeriods()
  const gradeYearsQuery = props.useGradeYears()
  const departmentsQuery = props.useDepartments()
  const majorsQuery = props.useMajors()
  const classesQuery = props.useClasses()
  const classScheduleQuery = props.useClassSchedule()
  const campusesQuery = props.useCampuses()
  const buildingsQuery = props.useBuildings()
  const roomsQuery = props.useRooms()
  const roomScheduleQuery = props.useRoomSchedule()

  const classKeyword = useStore((s) => s.classKeyword)
  const selectedClass = useStore((s) => s.selectedClass)
  const roomNameInput = useStore((s) => s.roomNameInput)
  const searchedRoomName = useStore((s) => s.searchedRoomName)
  const selectedRoom = useStore((s) => s.selectedRoom)
  const weekOverride = useStore((s) => s.weekOverride)

  useErrorToast(
    gradeYearsQuery.error ??
      departmentsQuery.error ??
      majorsQuery.error ??
      classesQuery.error ??
      classScheduleQuery.error ??
      campusesQuery.error ??
      buildingsQuery.error ??
      roomsQuery.error ??
      roomScheduleQuery.error ??
      undefined
  )

  const labels = useMemo(() => buildSchoolScheduleLabels(t), [t])

  const gradeYears = gradeYearsQuery.data ?? []
  const departments = departmentsQuery.data ?? []
  const majors = majorsQuery.data ?? []
  const classes = useMemo(() => classesQuery.data ?? [], [classesQuery.data])
  const campuses = campusesQuery.data ?? []
  const buildings = buildingsQuery.data ?? []
  const rooms = roomsQuery.data ?? []

  const hasClassFilter =
    prefs.grade !== FILTER_ALL || prefs.department !== FILTER_ALL || prefs.major !== FILTER_ALL
  const hasRoomFilter =
    searchedRoomName !== "" || prefs.campus !== FILTER_ALL || prefs.building !== FILTER_ALL

  const favoriteClassIds = useMemo(
    () => new Set(prefs.favoriteClasses.map((item) => item.classId)),
    [prefs.favoriteClasses]
  )
  const favoriteRoomCodes = useMemo(
    () => new Set(prefs.favoriteRooms.map((item) => item.code)),
    [prefs.favoriteRooms]
  )

  const deferredClassKeyword = useDeferredValue(classKeyword)
  const normalizedClassKeyword = deferredClassKeyword.trim().toLowerCase()
  const isMobile = useIsMobile()
  const filteredClasses = useMemo(
    () =>
      normalizedClassKeyword
        ? classes.filter(
            (cls) =>
              cls.className.toLowerCase().includes(normalizedClassKeyword) ||
              (cls.majorDisplay ?? "").toLowerCase().includes(normalizedClassKeyword)
          )
        : classes,
    [classes, normalizedClassKeyword]
  )

  const [classReturnedFromDetail, setClassReturnedFromDetail] = useState(false)
  const [roomReturnedFromDetail, setRoomReturnedFromDetail] = useState(false)

  return (
    <div className="flex flex-col gap-4" data-page="school-schedule">
      <Tabs
        value={prefs.tab}
        swipeable={selectedClass === null && selectedRoom === null}
        onValueChange={(value) => props.setTab(value === "room" ? "room" : "class")}
        className="gap-4"
      >
        <TabsList className="w-full">
          <TabsTrigger value="class">{t("classTab")}</TabsTrigger>
          <TabsTrigger value="room">{t("roomTab")}</TabsTrigger>
        </TabsList>

        <TabsContent value="class">
          {selectedClass ? (
            <div
              key={`class-detail:${selectedClass.classId}`}
              className="animate-in duration-250 ease-out fade-in-0 slide-in-from-right-4"
            >
              <CourseScheduleView
                title={selectedClass.className}
                subtitle={selectedClass.subtitle}
                courses={classScheduleQuery.data ?? []}
                isLoading={isQueryPending(classScheduleQuery)}
                isFavorite={favoriteClassIds.has(selectedClass.classId)}
                onToggleFavorite={() => props.toggleFavoriteClass(selectedClass)}
                snapshot={currentWeekQuery.data ?? null}
                calendar={termCalendarQuery.data}
                rawPeriods={periodsQuery.data ?? []}
                clockTick={clockTick}
                timeZone={timeZone}
                scheduleRules={scheduleRules}
                weekOverride={weekOverride}
                onWeekOverrideChange={actions.setWeekOverride}
                onBack={() => {
                  setClassReturnedFromDetail(true)
                  actions.selectClass(null)
                }}
                t={t}
                labels={labels}
              />
            </div>
          ) : (
            <div
              className={cn(
                "flex flex-col gap-4",
                classReturnedFromDetail &&
                  "animate-in duration-200 ease-out fade-in-0 slide-in-from-left-3"
              )}
            >
              {prefs.favoriteClasses.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground">
                    <Star className="size-3.5 fill-amber-400 text-amber-400" />
                    {t("favoritesClasses")}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {prefs.favoriteClasses.map((fav) => (
                      <Button
                        key={fav.classId}
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="h-7 rounded-full bg-card px-3 text-xs shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] dark:shadow-none dark:ring-foreground/10"
                        onClick={() => actions.selectClass(fav)}
                      >
                        {fav.className}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {isMobile ? (
                <div className="flex flex-col gap-2.5">
                  <div className="grid grid-cols-3 gap-2">
                    <ResponsiveSelect
                      value={prefs.grade}
                      onValueChange={props.setGrade}
                      title={t("grade")}
                      placeholder={t("grade")}
                      items={[
                        { value: FILTER_ALL, label: t("grade") },
                        ...gradeYears.map((item) => ({ value: item.id, label: item.name })),
                      ]}
                    />
                    <ResponsiveSelect
                      value={prefs.department}
                      onValueChange={props.setDepartment}
                      title={t("department")}
                      placeholder={t("department")}
                      items={[
                        { value: FILTER_ALL, label: t("department") },
                        ...departments.map((item) => ({ value: item.id, label: item.name })),
                      ]}
                    />
                    <ResponsiveSelect
                      value={prefs.major}
                      onValueChange={props.setMajor}
                      title={t("major")}
                      placeholder={t("major")}
                      items={[
                        { value: FILTER_ALL, label: t("major") },
                        ...majors.map((item) => ({ value: item.id, label: item.name })),
                      ]}
                    />
                  </div>

                  {hasClassFilter && classes.length > 0 && (
                    <div className="flex items-center gap-2">
                      <div className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          value={classKeyword}
                          onChange={(event) => actions.setClassKeyword(event.target.value)}
                          placeholder={t("classKeywordPlaceholder")}
                          className="h-9 pl-8 text-base md:text-xs"
                        />
                      </div>
                      <Badge variant="secondary" className="shrink-0 rounded-full text-xs">
                        {t("resultCount", { count: filteredClasses.length })}
                      </Badge>
                    </div>
                  )}
                </div>
              ) : (
                <Card>
                  <CardContent className="flex flex-col gap-3 pt-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <Field>
                        <FieldLabel>{t("grade")}</FieldLabel>
                        <ResponsiveSelect
                          value={prefs.grade}
                          onValueChange={props.setGrade}
                          title={t("grade")}
                          items={[
                            { value: FILTER_ALL, label: t("all") },
                            ...gradeYears.map((item) => ({ value: item.id, label: item.name })),
                          ]}
                        />
                      </Field>
                      <Field>
                        <FieldLabel>{t("department")}</FieldLabel>
                        <ResponsiveSelect
                          value={prefs.department}
                          onValueChange={props.setDepartment}
                          title={t("department")}
                          items={[
                            { value: FILTER_ALL, label: t("all") },
                            ...departments.map((item) => ({ value: item.id, label: item.name })),
                          ]}
                        />
                      </Field>
                      <Field>
                        <FieldLabel>{t("major")}</FieldLabel>
                        <ResponsiveSelect
                          value={prefs.major}
                          onValueChange={props.setMajor}
                          title={t("major")}
                          items={[
                            { value: FILTER_ALL, label: t("all") },
                            ...majors.map((item) => ({ value: item.id, label: item.name })),
                          ]}
                        />
                      </Field>
                    </div>

                    {hasClassFilter && classes.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="relative min-w-44 flex-1 sm:max-w-72">
                          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            value={classKeyword}
                            onChange={(event) => actions.setClassKeyword(event.target.value)}
                            placeholder={t("classKeywordPlaceholder")}
                            className="h-8 pl-8 text-base md:text-xs"
                          />
                        </div>
                        <Badge variant="secondary" className="text-xs">
                          {t("resultCount", { count: filteredClasses.length })}
                        </Badge>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}

              {!hasClassFilter ? (
                <EmptyState title={t("selectClassHint")} />
              ) : isQueryPending(classesQuery) && classes.length === 0 ? (
                <LoadingCards />
              ) : filteredClasses.length === 0 ? (
                <EmptyState title={t("noClasses")} />
              ) : isMobile ? (
                <ValidatingList validating={classesQuery.isRefreshing}>
                  <GroupedList inset="edge">
                    {filteredClasses.map((cls) => (
                      <ClassRow
                        key={cls.classId}
                        cls={cls}
                        grouped
                        isFavorite={favoriteClassIds.has(cls.classId)}
                        t={t}
                        onSelect={actions.selectClass}
                        onToggleFavorite={props.toggleFavoriteClass}
                      />
                    ))}
                  </GroupedList>
                </ValidatingList>
              ) : (
                <ValidatingList
                  validating={classesQuery.isRefreshing}
                  className="grid grid-cols-1 gap-2 md:grid-cols-2"
                >
                  {filteredClasses.map((cls) => (
                    <ClassRow
                      key={cls.classId}
                      cls={cls}
                      isFavorite={favoriteClassIds.has(cls.classId)}
                      t={t}
                      onSelect={actions.selectClass}
                      onToggleFavorite={props.toggleFavoriteClass}
                    />
                  ))}
                </ValidatingList>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="room">
          {selectedRoom ? (
            <div
              key={`room-detail:${selectedRoom.code}`}
              className="animate-in duration-250 ease-out fade-in-0 slide-in-from-right-4"
            >
              <CourseScheduleView
                title={selectedRoom.name}
                subtitle={selectedRoom.subtitle}
                courses={roomScheduleQuery.data ?? []}
                isLoading={isQueryPending(roomScheduleQuery)}
                isFavorite={favoriteRoomCodes.has(selectedRoom.code)}
                onToggleFavorite={() => props.toggleFavoriteRoom(selectedRoom)}
                snapshot={currentWeekQuery.data ?? null}
                calendar={termCalendarQuery.data}
                rawPeriods={periodsQuery.data ?? []}
                clockTick={clockTick}
                timeZone={timeZone}
                scheduleRules={scheduleRules}
                weekOverride={weekOverride}
                onWeekOverrideChange={actions.setWeekOverride}
                onBack={() => {
                  setRoomReturnedFromDetail(true)
                  actions.selectRoom(null)
                }}
                t={t}
                labels={labels}
              />
            </div>
          ) : (
            <div
              className={cn(
                "flex flex-col gap-4",
                roomReturnedFromDetail &&
                  "animate-in duration-200 ease-out fade-in-0 slide-in-from-left-3"
              )}
            >
              {prefs.favoriteRooms.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="flex items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground">
                    <Star className="size-3.5 fill-amber-400 text-amber-400" />
                    {t("favoritesRooms")}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {prefs.favoriteRooms.map((fav) => (
                      <Button
                        key={fav.code}
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="h-7 rounded-full bg-card px-3 text-xs shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] dark:shadow-none dark:ring-foreground/10"
                        onClick={() => actions.selectRoom(fav)}
                      >
                        {fav.name}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {isMobile ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex gap-2">
                    <div className="relative min-w-0 flex-1">
                      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        id="school-schedule-room-name"
                        value={roomNameInput}
                        onChange={(event) => actions.setRoomNameInput(event.target.value)}
                        placeholder={t("roomNamePlaceholder")}
                        className="h-10 pl-9 text-base md:text-sm"
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            actions.submitRoomSearch()
                          }
                        }}
                      />
                    </div>
                    <Button
                      type="button"
                      className="h-10 shrink-0 rounded-xl px-4"
                      onClick={() => actions.submitRoomSearch()}
                    >
                      {t("searchRoom")}
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <ResponsiveSelect
                      value={prefs.campus}
                      onValueChange={props.setCampus}
                      title={t("campus")}
                      placeholder={t("campus")}
                      items={[
                        { value: FILTER_ALL, label: t("campus") },
                        ...campuses.map((item) => ({ value: item.id, label: item.name })),
                      ]}
                    />
                    <ResponsiveSelect
                      value={prefs.building}
                      onValueChange={props.setBuilding}
                      title={t("building")}
                      placeholder={t("building")}
                      items={[
                        { value: FILTER_ALL, label: t("building") },
                        ...buildings.map((item) => ({ value: item.id, label: item.name })),
                      ]}
                    />
                  </div>
                </div>
              ) : (
                <Card>
                  <CardContent className="flex flex-col gap-3 pt-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <Field>
                        <FieldLabel>{t("campus")}</FieldLabel>
                        <ResponsiveSelect
                          value={prefs.campus}
                          onValueChange={props.setCampus}
                          title={t("campus")}
                          items={[
                            { value: FILTER_ALL, label: t("all") },
                            ...campuses.map((item) => ({ value: item.id, label: item.name })),
                          ]}
                        />
                      </Field>
                      <Field>
                        <FieldLabel>{t("building")}</FieldLabel>
                        <ResponsiveSelect
                          value={prefs.building}
                          onValueChange={props.setBuilding}
                          title={t("building")}
                          items={[
                            { value: FILTER_ALL, label: t("all") },
                            ...buildings.map((item) => ({ value: item.id, label: item.name })),
                          ]}
                        />
                      </Field>
                    </div>

                    <div className="flex gap-2">
                      <Input
                        id="school-schedule-room-name"
                        value={roomNameInput}
                        onChange={(event) => actions.setRoomNameInput(event.target.value)}
                        placeholder={t("roomNamePlaceholder")}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            actions.submitRoomSearch()
                          }
                        }}
                      />
                      <Button type="button" onClick={() => actions.submitRoomSearch()}>
                        <Search data-icon="inline-start" />
                        {t("searchRoom")}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}

              {!hasRoomFilter ? (
                <EmptyState title={t("selectRoomHint")} />
              ) : isQueryPending(roomsQuery) && rooms.length === 0 ? (
                <LoadingCards />
              ) : rooms.length === 0 ? (
                <EmptyState title={t("noRooms")} />
              ) : isMobile ? (
                <ValidatingList validating={roomsQuery.isRefreshing}>
                  <GroupedList inset="edge">
                    {rooms.map((room) => (
                      <RoomRow
                        key={room.code}
                        room={room}
                        grouped
                        isFavorite={favoriteRoomCodes.has(room.code)}
                        t={t}
                        onSelect={actions.selectRoom}
                        onToggleFavorite={props.toggleFavoriteRoom}
                      />
                    ))}
                  </GroupedList>
                </ValidatingList>
              ) : (
                <ValidatingList
                  validating={roomsQuery.isRefreshing}
                  className="grid grid-cols-1 gap-2 md:grid-cols-2"
                >
                  {rooms.map((room) => (
                    <RoomRow
                      key={room.code}
                      room={room}
                      isFavorite={favoriteRoomCodes.has(room.code)}
                      t={t}
                      onSelect={actions.selectRoom}
                      onToggleFavorite={props.toggleFavoriteRoom}
                    />
                  ))}
                </ValidatingList>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
