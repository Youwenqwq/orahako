import { useCallback, useEffect, useRef, useState } from "react"
import {
  AlarmClock,
  ArrowRight,
  BarChart3,
  BatteryCharging,
  Bell,
  Check,
  ChevronDown,
  Download,
  Globe,
  Info,
  Link2,
  Lock,
  Puzzle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Store,
  Upload,
} from "lucide-react"
import type { SessionSnapshot } from "@orahako/academic-sdk"
import type {
  DerivedComponentProps,
  ObservableSource,
  PluginManifest,
  SlotComponent,
} from "@orahako/sdk"
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
  Switch,
} from "@orahako/ui-primitives"
import "./slots"
import type { OnboardingDictionary, OnboardingStoreInstance } from "./store"

export const onboardingWizardChildren = {
  "onboarding.permissions": { kind: "list" },
  "onboarding.school.footer": { kind: "list" },
  "onboarding.step": { kind: "keyed" },
} as const

export const ONBOARDING_COMPLETING_EVENT = "orahako:onboarding-completing"
const EXIT_DURATION_MS = 420

const ONBOARDING_ANIMATION_STYLE = `
@keyframes orahako-ob-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes orahako-ob-rise {
  from {
    opacity: 0;
    transform: translate3d(0, 16px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@keyframes orahako-ob-step {
  from {
    opacity: 0;
    transform: translate3d(24px, 0, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@keyframes orahako-ob-item {
  from {
    opacity: 0;
    transform: translate3d(0, 10px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@keyframes orahako-ob-draw {
  from {
    stroke-dashoffset: 100;
    opacity: 0;
  }
  20% {
    opacity: 1;
  }
  to {
    stroke-dashoffset: 0;
    opacity: 1;
  }
}
@keyframes orahako-ob-spin-cw {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
@keyframes orahako-ob-spin-ccw {
  from {
    transform: rotate(45deg);
  }
  to {
    transform: rotate(-315deg);
  }
}
@keyframes orahako-ob-pulse-core {
  0%, 100% {
    transform: rotate(45deg) scale(1);
    opacity: 1;
  }
  50% {
    transform: rotate(45deg) scale(0.86);
    opacity: 0.72;
  }
}
@keyframes orahako-ob-orbit {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
@keyframes orahako-ob-exit-stage {
  from {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
  to {
    opacity: 0;
    transform: translate3d(0, -18px, 0) scale(0.975);
  }
}
@keyframes orahako-ob-exit-veil {
  0% {
    opacity: 1;
  }
  35% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
[data-onboarding-wizard] {
  animation: orahako-ob-fade 280ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
[data-onboarding-wizard][data-onboarding-exiting] {
  pointer-events: none;
  animation: orahako-ob-exit-veil ${EXIT_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
[data-onboarding-wizard][data-onboarding-exiting] [data-onboarding-main] {
  animation: orahako-ob-exit-stage 320ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
[data-onboarding-main] {
  animation: orahako-ob-rise 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
[data-onboarding-step] {
  animation: orahako-ob-step 380ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
[data-onboarding-item] {
  animation: orahako-ob-item 300ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
[data-onboarding-notice] {
  animation: orahako-ob-fade 220ms ease-out both;
}
[data-ob-draw] {
  stroke-dasharray: 100;
  stroke-dashoffset: 100;
  animation: orahako-ob-draw 1100ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
[data-ob-ring-outer] {
  transform-origin: 120px 120px;
  animation: orahako-ob-spin-cw 42s linear infinite;
}
[data-ob-square-mid] {
  transform-origin: 120px 120px;
  animation: orahako-ob-spin-ccw 34s linear infinite;
}
[data-ob-orbit] {
  transform-origin: 120px 120px;
  animation: orahako-ob-orbit 18s linear infinite;
}
[data-ob-core] {
  transform-origin: 120px 120px;
  animation: orahako-ob-pulse-core 4.2s ease-in-out infinite;
}
[data-ob-stagger] {
  animation: orahako-ob-rise 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@media (prefers-reduced-motion: reduce) {
  [data-onboarding-wizard],
  [data-onboarding-wizard][data-onboarding-exiting],
  [data-onboarding-wizard][data-onboarding-exiting] [data-onboarding-main],
  [data-onboarding-main],
  [data-onboarding-step],
  [data-onboarding-item],
  [data-onboarding-notice],
  [data-ob-draw],
  [data-ob-ring-outer],
  [data-ob-square-mid],
  [data-ob-orbit],
  [data-ob-core],
  [data-ob-stagger] {
    animation: none;
    transition: none;
    stroke-dashoffset: 0;
    opacity: 1;
  }
}
`.trim()

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  try {
    return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  } catch {
    return false
  }
}

function dispatchOnboardingCompleting(): void {
  if (
    typeof window === "undefined" ||
    typeof window.dispatchEvent !== "function" ||
    typeof CustomEvent !== "function"
  ) {
    return
  }
  try {
    window.dispatchEvent(new CustomEvent(ONBOARDING_COMPLETING_EVENT))
  } catch {
    // Ignore environments with non-standard CustomEvent implementations.
  }
}

function GeometricEmblem() {
  return (
    <div
      data-onboarding-emblem=""
      className="relative mx-auto flex size-52 items-center justify-center sm:size-60"
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 240 240"
        className="size-full text-foreground"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Crosshair construction axes */}
        <line
          x1="120"
          y1="14"
          x2="120"
          y2="226"
          pathLength={100}
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeWidth="1"
          data-ob-draw=""
          style={{ animationDelay: "40ms" }}
        />
        <line
          x1="14"
          y1="120"
          x2="226"
          y2="120"
          pathLength={100}
          stroke="currentColor"
          strokeOpacity="0.14"
          strokeWidth="1"
          data-ob-draw=""
          style={{ animationDelay: "100ms" }}
        />
        <line
          x1="44"
          y1="44"
          x2="196"
          y2="196"
          pathLength={100}
          stroke="currentColor"
          strokeOpacity="0.1"
          strokeWidth="1"
          data-ob-draw=""
          style={{ animationDelay: "180ms" }}
        />
        <line
          x1="196"
          y1="44"
          x2="44"
          y2="196"
          pathLength={100}
          stroke="currentColor"
          strokeOpacity="0.1"
          strokeWidth="1"
          data-ob-draw=""
          style={{ animationDelay: "240ms" }}
        />

        {/* Outer rotating calibration ring */}
        <g data-ob-ring-outer="">
          <circle
            cx="120"
            cy="120"
            r="90"
            stroke="currentColor"
            strokeOpacity="0.32"
            strokeWidth="1"
            strokeDasharray="3 7"
          />
          <line x1="120" y1="24" x2="120" y2="34" stroke="currentColor" strokeWidth="1.25" />
          <line x1="120" y1="206" x2="120" y2="216" stroke="currentColor" strokeWidth="1.25" />
          <line x1="24" y1="120" x2="34" y2="120" stroke="currentColor" strokeWidth="1.25" />
          <line x1="206" y1="120" x2="216" y2="120" stroke="currentColor" strokeWidth="1.25" />
        </g>

        {/* Precision solid inner ring */}
        <circle
          cx="120"
          cy="120"
          r="66"
          pathLength={100}
          stroke="currentColor"
          strokeOpacity="0.65"
          strokeWidth="1"
          data-ob-draw=""
          style={{ animationDelay: "120ms" }}
        />

        {/* Counter-rotating architectural square frame */}
        <g data-ob-square-mid="">
          <rect
            x="68"
            y="68"
            width="104"
            height="104"
            stroke="currentColor"
            strokeOpacity="0.45"
            strokeWidth="1"
          />
          <circle cx="68" cy="68" r="2.2" fill="currentColor" />
          <circle cx="172" cy="172" r="2.2" fill="currentColor" />
        </g>

        {/* Static orthogonal frame */}
        <rect
          x="78"
          y="78"
          width="84"
          height="84"
          pathLength={100}
          stroke="currentColor"
          strokeWidth="1.25"
          data-ob-draw=""
          style={{ animationDelay: "220ms" }}
        />

        {/* Orbiting geometric satellites */}
        <g data-ob-orbit="">
          <circle cx="120" cy="54" r="3.5" fill="currentColor" />
          <circle
            cx="120"
            cy="186"
            r="3.5"
            fill="var(--background)"
            stroke="currentColor"
            strokeWidth="1.25"
          />
        </g>

        {/* Central faceted diamond core */}
        <g data-ob-core="">
          <rect x="103" y="103" width="34" height="34" fill="currentColor" />
          <rect
            x="111"
            y="111"
            width="18"
            height="18"
            fill="var(--background)"
            stroke="var(--background)"
            strokeWidth="1"
          />
          <rect x="116.5" y="116.5" width="7" height="7" fill="currentColor" />
        </g>
      </svg>
    </div>
  )
}

function GeometricBrandMark({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-5 shrink-0 text-foreground", className)}
      fill="none"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="4" stroke="currentColor" strokeWidth="1.5" />
      <rect
        x="8.2"
        y="8.2"
        width="7.6"
        height="7.6"
        transform="rotate(45 12 12)"
        fill="currentColor"
      />
    </svg>
  )
}

export interface OnboardingSchoolChoice {
  readonly id: string
  readonly name: string
  readonly nameEn?: string
  readonly bundleId?: string
  readonly builtin?: boolean
  readonly local?: boolean
}

export interface OnboardingImportPluginResult {
  readonly manifest: PluginManifest
  readonly addedSchoolIds: readonly string[]
}

export interface OnboardingWizardInject {
  readonly hooks: {
    readonly storeHydrated: ObservableSource<boolean>
    readonly session: ObservableSource<SessionSnapshot>
    readonly schools: ObservableSource<readonly OnboardingSchoolChoice[]>
    readonly schoolsLoading: ObservableSource<boolean>
    readonly schoolsError: ObservableSource<string | null>
    readonly preview: ObservableSource<boolean>
    readonly extraSteps: ObservableSource<readonly string[]>
  }
  readonly retrySchoolDiscovery: () => void
  readonly exitPreview?: () => void
  readonly hasAnalytics?: () => boolean
  readonly setAnalyticsConsent?: (enabled: boolean) => void
  readonly hasMarket?: () => boolean
  readonly getMarketEnabled?: () => boolean
  readonly setMarketEnabled?: (enabled: boolean) => void
  readonly setUpdatesEnabled?: (enabled: boolean) => void
  readonly setCloudHostingEnabled?: (enabled: boolean) => void
  readonly isNative: () => boolean
  readonly isAndroid?: () => boolean
  readonly onForeground: (listener: () => void) => () => void
  readonly hasProvider: (schoolId: string) => boolean
  readonly canImportPlugin?: () => boolean
  readonly importCustomPlugin?: (file: Blob) => Promise<OnboardingImportPluginResult>
  readonly activateSchoolChoice: (school: OnboardingSchoolChoice) => Promise<void>
  readonly checkNotificationPermission?: () => Promise<boolean>
  readonly checkExactAlarmPermission?: () => Promise<boolean>
  readonly checkBatteryOptimization?: () => Promise<boolean>
  readonly requestNotificationPermission: () => Promise<boolean>
  readonly requestExactAlarmPermission: () => Promise<boolean>
  readonly requestBatteryOptimizationExemption: () => Promise<boolean>
}

export type OnboardingWizardProps = DerivedComponentProps<
  Record<string, never>,
  OnboardingDictionary,
  typeof onboardingWizardChildren,
  OnboardingStoreInstance,
  OnboardingWizardInject
>

export const OnboardingWizard: SlotComponent<OnboardingWizardProps> = (props) => {
  const { t, locale, useStore, actions, renderSlot } = props
  const storeHydrated = props.useStoreHydrated()
  const session = props.useSession()
  const schools = props.useSchools()
  const schoolsLoading = props.useSchoolsLoading()
  const schoolsError = props.useSchoolsError()
  const preview = props.usePreview()
  const extraSteps = props.useExtraSteps()
  const retrySchoolDiscovery = props.retrySchoolDiscovery

  const completed = useStore((state) => state.completed)
  const storedSchoolId = useStore((state) => state.selectedSchoolId)
  const skipSideloadWarning = useStore((state) => state.skipSideloadWarning)

  const [step, setStep] = useState<string>("welcome")
  const [marketEnabled, setMarketEnabled] = useState(true)
  const [updatesEnabled, setUpdatesEnabled] = useState(true)
  const [cloudHostingEnabled, setCloudHostingEnabled] = useState(true)
  const [analyticsEnabled, setAnalyticsEnabled] = useState(true)
  const [onlineSchoolDiscoveryAllowed, setOnlineSchoolDiscoveryAllowed] = useState(true)
  const [manifestExpanded, setManifestExpanded] = useState(false)
  const [selectedSchoolId, setSelectedSchoolId] = useState(
    () => storedSchoolId ?? schools[0]?.id ?? ""
  )
  const [installing, setInstalling] = useState(false)
  const [importingPlugin, setImportingPlugin] = useState(false)
  const [importFeedback, setImportFeedback] = useState<{
    readonly kind: "success" | "error"
    readonly message: string
  } | null>(null)
  const [sideloadDialogOpen, setSideloadDialogOpen] = useState(false)
  const [dontShowSideloadAgain, setDontShowSideloadAgain] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [error, setError] = useState(false)
  const [exitMode, setExitMode] = useState<"complete" | "dismiss" | "preview" | null>(null)
  const [permissionBusy, setPermissionBusy] = useState("")
  const [permissionResults, setPermissionResults] = useState<Record<string, boolean>>({})
  const fileInputRef = useRef<HTMLInputElement>(null)
  const exiting = exitMode !== null

  const {
    checkNotificationPermission,
    checkExactAlarmPermission,
    checkBatteryOptimization,
    isNative,
    exitPreview,
    onForeground,
  } = props

  useEffect(() => {
    if (exitMode === null) return
    const timer = setTimeout(() => {
      setExitMode(null)
      if (exitMode === "preview") {
        exitPreview?.()
      } else if (exitMode === "dismiss") {
        setDismissed(true)
      } else {
        actions.complete()
      }
    }, EXIT_DURATION_MS)
    return () => clearTimeout(timer)
  }, [actions, exitMode, exitPreview])

  useEffect(() => {
    if (!preview) return
    setStep("welcome")
    setDismissed(false)
    setExitMode(null)
    setError(false)
    setInstalling(false)
    setImportingPlugin(false)
    setImportFeedback(null)
    setSideloadDialogOpen(false)
    setOnlineSchoolDiscoveryAllowed(true)
    setManifestExpanded(false)
  }, [preview])

  const finish = useCallback(() => {
    if (exiting) return
    if (!preview) {
      dispatchOnboardingCompleting()
    }
    if (prefersReducedMotion()) {
      if (preview) {
        exitPreview?.()
      } else {
        actions.complete()
      }
      return
    }
    setExitMode(preview ? "preview" : "complete")
  }, [actions, exitPreview, exiting, preview])

  const dismissWithHandoff = useCallback(
    async (action: () => Promise<void> | void) => {
      if (exiting) return
      if (preview) {
        finish()
        return
      }
      if (prefersReducedMotion()) {
        await action()
        dispatchOnboardingCompleting()
        setDismissed(true)
        return
      }
      setExitMode("dismiss")
      try {
        await action()
        dispatchOnboardingCompleting()
      } catch (err) {
        setExitMode(null)
        throw err
      }
    },
    [exiting, finish, preview]
  )
  const hydrated = storeHydrated && session.hasHydrated
  const visible =
    preview || exiting || (hydrated && !completed && !dismissed && !session.isAuthenticated)
  const schoolLocked = !preview && storedSchoolId !== null
  const showMarketOption = props.hasMarket?.() ?? false
  const flowSteps: readonly string[] = [
    "agreement",
    ...extraSteps,
    "online-services",
    "school",
    "permissions",
  ]
  const activeStep: string = schoolLocked ? "permissions" : step
  const onPermissionsStep = visible && activeStep === "permissions"
  const native = isNative()
  const showAndroidPermissions = props.isAndroid ? props.isAndroid() : native
  const showAnalyticsOption = props.hasAnalytics?.() ?? false

  useEffect(() => {
    if (!onPermissionsStep || !native) return
    let disposed = false

    const refreshPermissions = (): void => {
      const checks: Array<readonly [string, (() => Promise<boolean>) | undefined]> = [
        ["notifications", checkNotificationPermission],
        ...(showAndroidPermissions
          ? ([
              ["exactAlarm", checkExactAlarmPermission],
              ["battery", checkBatteryOptimization],
            ] as const)
          : []),
      ]
      for (const [key, check] of checks) {
        if (!check) continue
        void check()
          .then((granted) => {
            if (disposed || !granted) return
            setPermissionResults((current) =>
              current[key] === true ? current : { ...current, [key]: true }
            )
          })
          .catch(() => {})
      }
    }

    const onReturnToApp = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      refreshPermissions()
    }

    refreshPermissions()
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("focus", onReturnToApp)
    }
    const removeForegroundListener = onForeground(refreshPermissions)

    return () => {
      disposed = true
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("focus", onReturnToApp)
      }
      removeForegroundListener()
    }
  }, [
    checkBatteryOptimization,
    checkExactAlarmPermission,
    checkNotificationPermission,
    native,
    showAndroidPermissions,
    onPermissionsStep,
    onForeground,
  ])

  if (!hydrated) {
    return (
      <div
        aria-hidden="true"
        data-onboarding-hydrating=""
        className="fixed inset-0 z-50 bg-background"
      />
    )
  }

  if (!visible) return null

  // A persisted school choice means the user already confirmed it; never unlock it again.
  const activeSchoolId = selectedSchoolId || schools[0]?.id || ""
  const totalSteps = flowSteps.length
  const stepIndex = flowSteps.indexOf(activeStep)
  const currentStepNumber = stepIndex >= 0 ? stepIndex + 1 : totalSteps
  const progressPercent = (currentStepNumber / totalSteps) * 100

  function advanceFrom(current: string) {
    const idx = flowSteps.indexOf(current)
    const nextStep = idx >= 0 ? flowSteps[idx + 1] : undefined
    if (nextStep) {
      setStep(nextStep)
    } else {
      finish()
    }
  }

  function acceptTermsAndContinue() {
    advanceFrom("agreement")
  }

  function applyOnlineServicesAndContinue(localOnly: boolean) {
    const nextMarket = localOnly ? false : marketEnabled
    const nextUpdates = localOnly ? false : updatesEnabled
    const nextCloudHosting = localOnly ? false : cloudHostingEnabled
    const nextAnalytics = localOnly ? false : analyticsEnabled
    setOnlineSchoolDiscoveryAllowed(!localOnly && (!showMarketOption || nextMarket))
    if (!preview) {
      if (showMarketOption) {
        props.setMarketEnabled?.(nextMarket)
      }
      props.setUpdatesEnabled?.(nextUpdates)
      props.setCloudHostingEnabled?.(nextCloudHosting)
      if (showAnalyticsOption) {
        props.setAnalyticsConsent?.(nextAnalytics)
      }
    }
    advanceFrom("online-services")
  }

  const canImportPlugin = (props.canImportPlugin?.() ?? false) && Boolean(props.importCustomPlugin)

  function handleImportPluginClick() {
    if (preview || installing || importingPlugin || exiting || !canImportPlugin) return
    if (skipSideloadWarning) {
      fileInputRef.current?.click()
      return
    }
    setDontShowSideloadAgain(false)
    setSideloadDialogOpen(true)
  }

  function confirmSideloadWarning() {
    if (dontShowSideloadAgain && !preview) {
      actions.setSkipSideloadWarning(true)
    }
    setSideloadDialogOpen(false)
    fileInputRef.current?.click()
  }

  async function handlePluginFileSelected(file: File | undefined) {
    if (!file || !props.importCustomPlugin || preview) return
    setImportingPlugin(true)
    setImportFeedback(null)
    setError(false)
    try {
      const result = await props.importCustomPlugin(file)
      if (result.addedSchoolIds.length > 0) {
        setSelectedSchoolId(result.addedSchoolIds[0])
        setImportFeedback({
          kind: "success",
          message: t("importSuccessSchool", { name: result.manifest.name }),
        })
      } else {
        setImportFeedback({
          kind: "success",
          message: t("importSuccessOther", { name: result.manifest.name }),
        })
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message.trim() : ""
      setImportFeedback({
        kind: "error",
        message: reason ? t("importFailed", { reason }) : t("importFailedGeneric"),
      })
    } finally {
      setImportingPlugin(false)
    }
  }

  async function selectSchoolAndContinue() {
    const school = schools.find((item) => item.id === activeSchoolId) ?? schools[0]
    if (!school) return
    if (preview) {
      setStep("permissions")
      return
    }
    setInstalling(true)
    setError(false)
    try {
      await props.activateSchoolChoice(school)
      actions.selectSchool(school.id)
      setStep("permissions")
    } catch {
      setError(true)
    } finally {
      setInstalling(false)
    }
  }

  async function requestPermission(key: string, request: () => Promise<boolean>) {
    setPermissionBusy(key)
    try {
      const granted = await request()
      setPermissionResults((current) => ({ ...current, [key]: granted }))
    } catch {
      setPermissionResults((current) => ({ ...current, [key]: false }))
    } finally {
      setPermissionBusy("")
    }
  }

  const permissions = [
    ...(native || typeof Notification !== "undefined"
      ? [
          {
            id: "notifications",
            title: t("notifications"),
            icon: Bell,
            request: () => props.requestNotificationPermission(),
          },
        ]
      : []),
    ...(showAndroidPermissions
      ? [
          {
            id: "exactAlarm",
            title: t("exactAlarm"),
            icon: AlarmClock,
            request: () => props.requestExactAlarmPermission(),
          },
          {
            id: "battery",
            title: t("battery"),
            icon: BatteryCharging,
            request: () => props.requestBatteryOptimizationExemption(),
          },
        ]
      : []),
  ]

  return (
    <div
      data-onboarding-wizard=""
      data-onboarding-exiting={exiting ? "" : undefined}
      className="fixed inset-0 z-50 overflow-y-auto bg-background text-foreground"
      role="dialog"
      aria-modal="true"
      aria-label={t("title")}
    >
      <style data-onboarding-animations="">{ONBOARDING_ANIMATION_STYLE}</style>

      {/* Architectural hairline backdrop */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className="absolute inset-0 opacity-[0.045] dark:opacity-[0.06]"
          style={{
            backgroundImage:
              "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
            backgroundSize: "48px 48px",
            maskImage: "radial-gradient(circle at 50% 45%, black 20%, transparent 78%)",
            WebkitMaskImage: "radial-gradient(circle at 50% 45%, black 20%, transparent 78%)",
          }}
        />
        <div className="absolute inset-y-0 left-6 hidden w-px bg-border/60 sm:block" />
        <div className="absolute inset-y-0 right-6 hidden w-px bg-border/60 sm:block" />
      </div>

      {preview && (
        <div
          data-onboarding-preview-bar=""
          className="fixed top-4 right-4 z-10 flex items-center gap-2 rounded-full border border-border/80 bg-background/90 px-2.5 py-1.5 shadow-sm backdrop-blur"
        >
          <Badge variant="secondary" className="text-[11px]">
            {t("previewBadge")}
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => props.exitPreview?.()}
          >
            {t("exitPreview")}
          </Button>
        </div>
      )}

      <main
        data-onboarding-main=""
        className="relative mx-auto flex min-h-svh w-full max-w-md flex-col justify-center px-6 py-10"
      >
        {activeStep === "welcome" ? (
          <section
            key="welcome"
            data-onboarding-step="welcome"
            className="flex flex-col items-center text-center"
          >
            <div data-ob-stagger="" style={{ animationDelay: "40ms" }} className="mb-10 w-full">
              <GeometricEmblem />
            </div>

            <h1
              data-ob-stagger=""
              style={{ animationDelay: "200ms" }}
              className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl"
            >
              {t("welcomeTitle")}
            </h1>

            <div
              data-ob-stagger=""
              style={{ animationDelay: "320ms" }}
              className="mt-10 flex w-full flex-col gap-3"
            >
              <Button
                type="button"
                size="lg"
                onClick={() => setStep("agreement")}
                className="group h-12 w-full rounded-xl bg-primary text-primary-foreground transition-all duration-200 hover:bg-primary/90 active:scale-[0.985]"
              >
                <span className="tracking-wide">{t("getStarted")}</span>
                <ArrowRight
                  data-icon="inline-end"
                  className="size-4 transition-transform duration-200 group-hover:translate-x-1"
                />
              </Button>
            </div>
          </section>
        ) : (
          <div className="relative py-4">
            <div className="mb-8 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <GeometricBrandMark />
                  <span className="text-sm font-semibold tracking-wide">{t("title")}</span>
                </div>
                <span className="font-mono text-xs tracking-wider text-muted-foreground tabular-nums">
                  0{currentStepNumber} / 0{totalSteps}
                </span>
              </div>
              <div
                className="h-0.5 w-full overflow-hidden rounded-full bg-border"
                aria-hidden="true"
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-400 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>

            {activeStep === "agreement" ? (
              <section key="agreement" data-onboarding-step="agreement">
                <h1 className="text-2xl font-semibold tracking-tight">{t("beforeStartTitle")}</h1>
                <p className="mt-1.5 mb-6 text-sm text-muted-foreground">{t("beforeStartDesc")}</p>

                <div className="divide-y divide-border border-y border-border">
                  {[
                    {
                      id: "unofficial",
                      icon: Info,
                      title: t("termUnofficialTitle"),
                      desc: t("termUnofficialDesc"),
                    },
                    {
                      id: "local",
                      icon: Lock,
                      title: t("termLocalTitle"),
                      desc: native ? t("termLocalDescNative") : t("termLocalDescWeb"),
                    },
                    {
                      id: "plugins",
                      icon: Puzzle,
                      title: t("termPluginsTitle"),
                      desc: t("termPluginsDesc"),
                    },
                  ].map((item, index) => {
                    const Icon = item.icon
                    return (
                      <div
                        key={item.id}
                        data-onboarding-item=""
                        style={{ animationDelay: `${index * 45}ms` }}
                        className="flex items-start gap-3 py-4"
                      >
                        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border">
                          <Icon className="size-4 text-foreground" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{item.title}</p>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {item.desc}
                          </p>
                        </div>
                      </div>
                    )
                  })}
                </div>

                <Button
                  type="button"
                  onClick={acceptTermsAndContinue}
                  className="group mt-7 h-11 w-full rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
                >
                  <span>{t("agreeAndContinue")}</span>
                  <ArrowRight
                    data-icon="inline-end"
                    className="size-4 transition-transform duration-200 group-hover:translate-x-1"
                  />
                </Button>
              </section>
            ) : extraSteps.includes(activeStep) ? (
              <section key={activeStep} data-onboarding-step={activeStep}>
                {renderSlot(
                  "onboarding.step",
                  {
                    preview,
                    next: () => advanceFrom(activeStep),
                    skip: () => advanceFrom(activeStep),
                  },
                  { key: activeStep }
                )}
              </section>
            ) : activeStep === "online-services" ? (
              <section key="online-services" data-onboarding-step="online-services">
                <h1 className="text-2xl font-semibold tracking-tight">
                  {t("onlineServicesTitle")}
                </h1>
                <p className="mt-1.5 mb-5 text-sm text-muted-foreground">
                  {t("onlineServicesDesc")}
                </p>

                <div className="divide-y divide-border border-y border-border">
                  {[
                    ...(showMarketOption
                      ? [
                          {
                            id: "market",
                            icon: Store,
                            title: t("onlineServicesMarketTitle"),
                            desc: t("onlineServicesMarketDesc"),
                            checked: marketEnabled,
                            onChange: setMarketEnabled,
                          },
                        ]
                      : []),
                    {
                      id: "updates",
                      icon: RefreshCw,
                      title: t("onlineServicesUpdatesTitle"),
                      desc: t("onlineServicesUpdatesDesc"),
                      checked: updatesEnabled,
                      onChange: setUpdatesEnabled,
                    },
                    {
                      id: "cloud-hosting",
                      icon: Link2,
                      title: t("onlineServicesCloudHostingTitle"),
                      desc: t("onlineServicesCloudHostingDesc"),
                      checked: cloudHostingEnabled,
                      onChange: setCloudHostingEnabled,
                    },
                    ...(showAnalyticsOption
                      ? [
                          {
                            id: "analytics",
                            icon: BarChart3,
                            title: t("analyticsTitle"),
                            desc: t("analyticsDesc"),
                            checked: analyticsEnabled,
                            onChange: setAnalyticsEnabled,
                          },
                        ]
                      : []),
                  ].map((item, index) => {
                    const Icon = item.icon
                    const switchId = `onboarding-online-${item.id}`
                    return (
                      <div
                        key={item.id}
                        data-onboarding-item=""
                        style={{ animationDelay: `${index * 45}ms` }}
                        className="flex items-start gap-3 py-3.5"
                      >
                        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary/85 dark:bg-primary/14 dark:text-primary/90">
                          <Icon className="size-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <label
                            htmlFor={switchId}
                            className="block cursor-pointer text-sm font-medium"
                          >
                            {item.title}
                          </label>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {item.desc}
                          </p>
                        </div>
                        <Switch
                          id={switchId}
                          checked={item.checked}
                          onCheckedChange={item.onChange}
                          className="mt-0.5 shrink-0"
                        />
                      </div>
                    )
                  })}
                </div>

                <div className="mt-4">
                  <button
                    type="button"
                    data-onboarding-manifest-toggle=""
                    aria-expanded={manifestExpanded}
                    onClick={() => setManifestExpanded((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl bg-muted/50 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/80"
                  >
                    <span className="flex items-center gap-2">
                      <ShieldCheck className="size-3.5 shrink-0 text-primary" />
                      {t("onlineServicesManifestToggle")}
                    </span>
                    <ChevronDown
                      className={cn(
                        "size-4 shrink-0 text-muted-foreground transition-transform duration-200",
                        manifestExpanded && "rotate-180"
                      )}
                    />
                  </button>

                  {manifestExpanded && (
                    <div
                      data-onboarding-manifest-panel=""
                      className="mt-2 divide-y divide-border/70 rounded-xl bg-muted/40 px-3.5 py-1 text-xs"
                    >
                      {[
                        ...(showMarketOption
                          ? [
                              {
                                id: "market",
                                title: t("onlineServicesMarketTitle"),
                                host: t("onlineServicesManifestMarketHost"),
                                desc: t("onlineServicesManifestMarketDesc"),
                              },
                            ]
                          : []),
                        {
                          id: "updates",
                          title: t("onlineServicesUpdatesTitle"),
                          host: t("onlineServicesManifestUpdatesHost"),
                          desc: t("onlineServicesManifestUpdatesDesc"),
                        },
                        {
                          id: "schedule",
                          title: t("onlineServicesCloudHostingTitle"),
                          host: t("onlineServicesManifestScheduleHost"),
                          desc: t("onlineServicesManifestScheduleDesc"),
                        },
                        ...(showAnalyticsOption
                          ? [
                              {
                                id: "analytics",
                                title: t("analyticsTitle"),
                                host: t("onlineServicesManifestAnalyticsHost"),
                                desc: t("onlineServicesManifestAnalyticsDesc"),
                              },
                            ]
                          : []),
                      ].map((row) => (
                        <div key={row.id} className="flex flex-col gap-0.5 py-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-medium text-foreground">{row.title}</span>
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {row.host}
                            </span>
                          </div>
                          <p className="leading-relaxed text-muted-foreground">{row.desc}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                  {t("onlineServicesBoundaryNote")}
                </p>

                <div className="mt-6 flex flex-col gap-2.5">
                  <Button
                    type="button"
                    data-onboarding-online-services-confirm=""
                    onClick={() => applyOnlineServicesAndContinue(false)}
                    className="group h-11 w-full rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
                  >
                    <span>{t("onlineServicesContinue")}</span>
                    <ArrowRight
                      data-icon="inline-end"
                      className="size-4 transition-transform duration-200 group-hover:translate-x-1"
                    />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-onboarding-online-services-local=""
                    onClick={() => applyOnlineServicesAndContinue(true)}
                    className="h-11 w-full rounded-xl transition-all active:scale-[0.985]"
                  >
                    {t("onlineServicesLocalOnly")}
                  </Button>
                </div>
              </section>
            ) : activeStep === "school" ? (
              <section key="school" data-onboarding-step="school">
                <h1 className="text-2xl font-semibold tracking-tight">{t("chooseSchool")}</h1>
                <p className="mt-1.5 mb-6 text-sm text-muted-foreground">{t("chooseSchoolDesc")}</p>

                <div className="space-y-2.5">
                  {schools.map((school, index) => {
                    const isSelected = activeSchoolId === school.id
                    const isOnlineMissing = !school.builtin && !props.hasProvider(school.id)
                    return (
                      <button
                        key={school.id}
                        type="button"
                        data-onboarding-item=""
                        style={{ animationDelay: `${Math.min(index, 6) * 45}ms` }}
                        disabled={installing}
                        onClick={() => setSelectedSchoolId(school.id)}
                        className={cn(
                          "group relative flex h-14 w-full items-center justify-between rounded-xl border px-4 text-left transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.985] disabled:opacity-50",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border hover:border-foreground/40 hover:bg-muted/50"
                        )}
                        aria-pressed={isSelected}
                      >
                        <span className="flex items-center gap-3">
                          <span
                            className={cn(
                              "font-mono text-[11px] tabular-nums",
                              isSelected ? "text-primary-foreground/75" : "text-muted-foreground"
                            )}
                          >
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <span className="font-medium">
                            {locale === "en" && school.nameEn ? school.nameEn : school.name}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          {school.local && (
                            <Badge
                              variant="secondary"
                              className={cn(
                                "text-[10px]",
                                isSelected && "bg-primary-foreground/20 text-primary-foreground"
                              )}
                            >
                              {t("localImported")}
                            </Badge>
                          )}
                          {!school.local && isOnlineMissing && (
                            <Badge
                              variant="secondary"
                              className={cn(
                                "text-[10px]",
                                isSelected && "bg-primary-foreground/20 text-primary-foreground"
                              )}
                            >
                              {t("online")}
                            </Badge>
                          )}
                          <Check
                            className={cn(
                              "size-4 transition-all duration-200",
                              isSelected ? "scale-100 opacity-100" : "scale-75 opacity-0"
                            )}
                            aria-hidden={!isSelected}
                          />
                        </span>
                      </button>
                    )
                  })}
                </div>

                {schoolsLoading && (
                  <p
                    role="status"
                    data-onboarding-notice=""
                    className="mt-4 flex items-center gap-2 text-xs tracking-wide text-muted-foreground"
                  >
                    <Spinner data-icon="inline-start" />
                    {t("loadingSchools")}
                  </p>
                )}
                {schoolsError && (
                  <div
                    role="alert"
                    data-onboarding-notice=""
                    className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
                  >
                    <span>{t("discoveryFailed")}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-lg"
                      onClick={() => retrySchoolDiscovery()}
                    >
                      {t("retry")}
                    </Button>
                  </div>
                )}
                {error && (
                  <p
                    role="alert"
                    data-onboarding-notice=""
                    className="mt-4 text-xs text-destructive"
                  >
                    {t("installFailed")}
                  </p>
                )}
                {importFeedback && (
                  <p
                    role={importFeedback.kind === "error" ? "alert" : "status"}
                    data-onboarding-notice=""
                    data-onboarding-import-feedback={importFeedback.kind}
                    className={cn(
                      "mt-4 rounded-xl px-3.5 py-2.5 text-xs leading-relaxed",
                      importFeedback.kind === "error"
                        ? "bg-destructive/10 text-destructive"
                        : "bg-primary/10 text-foreground dark:bg-primary/14"
                    )}
                  >
                    {importFeedback.message}
                  </p>
                )}

                {(onlineSchoolDiscoveryAllowed || canImportPlugin) && (
                  <div
                    className={cn(
                      "mt-4",
                      onlineSchoolDiscoveryAllowed && canImportPlugin && "grid grid-cols-2 gap-2.5"
                    )}
                  >
                    {onlineSchoolDiscoveryAllowed && (
                      <Button
                        type="button"
                        variant="outline"
                        className="h-10 w-full rounded-xl border-dashed px-3 text-xs transition-transform active:scale-[0.99] sm:text-sm"
                        disabled={installing || importingPlugin || schoolsLoading}
                        onClick={() => retrySchoolDiscovery()}
                      >
                        {schoolsLoading ? (
                          <Spinner data-icon="inline-start" />
                        ) : (
                          <Globe data-icon="inline-start" className="size-4 shrink-0" />
                        )}
                        <span className="truncate">{t("moreSchools")}</span>
                      </Button>
                    )}
                    {canImportPlugin && (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          data-onboarding-import-plugin=""
                          className="h-10 w-full rounded-xl border-dashed px-3 text-xs transition-transform active:scale-[0.99] sm:text-sm"
                          disabled={preview || installing || importingPlugin || exiting}
                          onClick={handleImportPluginClick}
                        >
                          {importingPlugin ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <Upload data-icon="inline-start" className="size-4 shrink-0" />
                          )}
                          <span className="truncate">
                            {importingPlugin ? t("importingPlugin") : t("importPlugin")}
                          </span>
                        </Button>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".zip,application/zip"
                          className="hidden"
                          data-onboarding-import-input=""
                          disabled={preview || installing || importingPlugin || exiting}
                          onChange={(event) => {
                            const file = event.target.files?.[0]
                            event.target.value = ""
                            void handlePluginFileSelected(file)
                          }}
                        />
                      </>
                    )}
                  </div>
                )}

                <p className="mt-5 text-xs text-muted-foreground">{t("schoolLocked")}</p>

                <Button
                  className="mt-2.5 h-11 w-full rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
                  disabled={installing || importingPlugin || exiting || !activeSchoolId}
                  onClick={() => void selectSchoolAndContinue()}
                >
                  {installing ? <Spinner data-icon="inline-start" /> : null}
                  {!installing && activeSchoolId && !props.hasProvider(activeSchoolId) ? (
                    <Download data-icon="inline-start" />
                  ) : null}
                  {installing ? t("installing") : t("confirm")}
                </Button>

                {renderSlot("onboarding.school.footer", {
                  disabled: installing || importingPlugin || exiting,
                  dismissWithHandoff,
                })}

                <Dialog open={sideloadDialogOpen} onOpenChange={setSideloadDialogOpen}>
                  <DialogContent className="sm:max-w-md" data-onboarding-sideload-dialog="">
                    <DialogHeader>
                      <DialogTitle className="flex items-center gap-2">
                        <ShieldAlert className="size-4 text-amber-600 dark:text-amber-400" />
                        <span>{t("sideloadWarningTitle")}</span>
                      </DialogTitle>
                      <DialogDescription>{t("sideloadWarningDesc")}</DialogDescription>
                    </DialogHeader>
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground select-none">
                      <Checkbox
                        checked={dontShowSideloadAgain}
                        onCheckedChange={(checked) => setDontShowSideloadAgain(checked === true)}
                        data-onboarding-sideload-dont-show=""
                      />
                      <span>{t("sideloadWarningDontShow")}</span>
                    </label>
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setSideloadDialogOpen(false)}
                      >
                        {t("sideloadWarningCancel")}
                      </Button>
                      <Button
                        type="button"
                        data-onboarding-sideload-confirm=""
                        onClick={confirmSideloadWarning}
                      >
                        {t("sideloadWarningContinue")}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </section>
            ) : (
              <section key="permissions" data-onboarding-step="permissions">
                <h1 className="text-2xl font-semibold tracking-tight">{t("permissions")}</h1>
                <p className="mt-1.5 mb-6 text-sm text-muted-foreground">{t("permissionsDesc")}</p>

                {permissions.length === 0 ? (
                  <div className="border-y border-border py-6 text-sm text-muted-foreground">
                    {t("noPermissions")}
                  </div>
                ) : (
                  <div className="divide-y divide-border border-y border-border">
                    {permissions.map((permission, index) => {
                      const result = permissionResults[permission.id]
                      const busy = permissionBusy === permission.id
                      const Icon = permission.icon
                      return (
                        <div
                          key={permission.id}
                          data-onboarding-item=""
                          style={{ animationDelay: `${Math.min(index, 6) * 50}ms` }}
                          className="flex h-16 items-center gap-3 px-1"
                        >
                          <div className="flex size-9 items-center justify-center rounded-lg border border-border">
                            <Icon className="size-4 text-foreground" />
                          </div>
                          <span className="flex-1 text-sm font-medium">{permission.title}</span>
                          <Button
                            variant={result ? "secondary" : "outline"}
                            size="sm"
                            className="rounded-lg transition-all duration-200 active:scale-[0.97]"
                            disabled={result === true || Boolean(permissionBusy) || exiting}
                            onClick={() =>
                              void requestPermission(permission.id, permission.request)
                            }
                          >
                            {busy ? <Spinner data-icon="inline-start" /> : null}
                            {result === true ? <Check data-icon="inline-start" /> : null}
                            {result === true
                              ? t("enabled")
                              : result === false
                                ? t("retry")
                                : t("allow")}
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                )}

                {!preview && renderSlot("onboarding.permissions")}

                <div className="mt-8 flex items-center gap-3">
                  <Button
                    variant="ghost"
                    className="h-11 rounded-xl px-4"
                    disabled={exiting}
                    onClick={finish}
                  >
                    {t("skip")}
                  </Button>
                  <Button
                    className="group h-11 flex-1 rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
                    disabled={exiting}
                    onClick={finish}
                  >
                    <span>{t("finish")}</span>
                    <ArrowRight
                      data-icon="inline-end"
                      className="size-4 transition-transform duration-200 group-hover:translate-x-1"
                    />
                  </Button>
                </div>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
