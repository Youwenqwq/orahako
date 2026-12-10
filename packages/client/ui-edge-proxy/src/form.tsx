import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react"
import type { Translator } from "@orahako/sdk"
import { Badge, Button, cn, Input, Spinner, useHaptics } from "@orahako/ui-primitives"
import type { EdgeProxyDictionary } from "./dictionary"
import type { EdgeProxyMode } from "./store"

export type EdgeProxyVerifyOutcome = "ok" | "unauthorized" | "network"

export interface EdgeProxyVerifyResult {
  readonly outcome: EdgeProxyVerifyOutcome
  readonly authRequired?: boolean
}

export const SECRET_TAP_TARGET = 5
const SECRET_TAP_WINDOW_MS = 1800
const UNLOCK_BURST_MS = 720
const RING_RADIUS = 20
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

const EDGE_PROXY_ANIMATION_STYLE = `
@keyframes orahako-ep-ripple {
  0% {
    transform: scale(0.82);
    opacity: 0.72;
  }
  100% {
    transform: scale(1.62);
    opacity: 0;
  }
}
@keyframes orahako-ep-pop {
  0% {
    transform: scale(0.84) rotate(-18deg);
  }
  55% {
    transform: scale(1.12) rotate(8deg);
  }
  100% {
    transform: scale(1) rotate(0deg);
  }
}
@keyframes orahako-ep-spark {
  0% {
    transform: translate(-50%, -50%) rotate(var(--ep-angle)) translateY(-6px) scale(0.4);
    opacity: 0;
  }
  25% {
    opacity: 1;
  }
  100% {
    transform: translate(-50%, -50%) rotate(var(--ep-angle)) translateY(-28px) scale(0.95);
    opacity: 0;
  }
}
[data-ep-ripple] {
  animation: orahako-ep-ripple 640ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
[data-ep-pop] {
  animation: orahako-ep-pop 460ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
[data-ep-spark] {
  animation: orahako-ep-spark 620ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
@media (prefers-reduced-motion: reduce) {
  [data-ep-ripple],
  [data-ep-pop],
  [data-ep-spark] {
    animation: none !important;
  }
}
`

export function isValidProxyEndpoint(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return false
  if (trimmed.startsWith("/")) {
    return trimmed.length > 1 && !trimmed.startsWith("//")
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === "https:" || parsed.protocol === "http:"
  } catch {
    return false
  }
}

export interface EdgeProxyFormProps {
  readonly variant: "onboarding" | "settings"
  readonly t: Translator<EdgeProxyDictionary>
  readonly initialMode: EdgeProxyMode
  readonly initialEndpoint: string
  readonly initialToken: string
  readonly lastAuthError: boolean
  readonly builtinEndpoint: string
  readonly docsUrl: string
  readonly preview?: boolean
  readonly verifyProxy: (endpoint: string, token: string) => Promise<EdgeProxyVerifyResult>
  readonly onSave: (payload: {
    readonly mode: EdgeProxyMode
    readonly endpoint: string
    readonly token: string
  }) => void
  readonly onClear?: () => void
  readonly onSuccess?: () => void
  readonly onSkip?: () => void
}

const SPARK_ANGLES = ["25deg", "115deg", "205deg", "295deg"] as const

export function EdgeProxyForm(props: EdgeProxyFormProps) {
  const {
    variant,
    t,
    initialMode,
    initialEndpoint,
    initialToken,
    lastAuthError,
    builtinEndpoint,
    docsUrl,
    preview = false,
    verifyProxy,
    onSave,
    onClear,
    onSuccess,
    onSkip,
  } = props

  const haptics = useHaptics()
  const [mode, setMode] = useState<EdgeProxyMode>(initialMode)
  const [endpoint, setEndpoint] = useState(initialEndpoint)
  const [token, setToken] = useState(initialToken)
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const [tapCount, setTapCount] = useState(0)
  const [burstKey, setBurstKey] = useState(0)
  const [popping, setPopping] = useState(false)
  const [justUnlockedBuiltin, setJustUnlockedBuiltin] = useState(false)

  const tapResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const popTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tokenInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setMode(initialMode)
    setEndpoint(initialEndpoint)
    setToken(initialToken)
  }, [initialMode, initialEndpoint, initialToken])

  useEffect(() => {
    return () => {
      if (tapResetTimerRef.current !== null) clearTimeout(tapResetTimerRef.current)
      if (popTimerRef.current !== null) clearTimeout(popTimerRef.current)
      if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current)
    }
  }, [])

  const isBuiltin = mode === "builtin"
  const hasSavedConfig =
    initialMode === "builtin" ? initialToken.trim().length > 0 : initialEndpoint.trim().length > 0

  function triggerUnlockBurst(nextMode: EdgeProxyMode) {
    setBurstKey((prev) => prev + 1)
    setPopping(true)
    setJustUnlockedBuiltin(nextMode === "builtin")
    if (popTimerRef.current !== null) clearTimeout(popTimerRef.current)
    popTimerRef.current = setTimeout(() => {
      setPopping(false)
    }, 480)
    if (burstTimerRef.current !== null) clearTimeout(burstTimerRef.current)
    burstTimerRef.current = setTimeout(() => {
      setJustUnlockedBuiltin(false)
    }, UNLOCK_BURST_MS + 1400)
  }

  function handleSecretIconTap() {
    if (submitting) return
    if (tapResetTimerRef.current !== null) clearTimeout(tapResetTimerRef.current)

    const nextCount = tapCount + 1

    if (nextCount >= SECRET_TAP_TARGET) {
      setTapCount(0)
      const nextMode: EdgeProxyMode = isBuiltin ? "custom" : "builtin"
      setMode(nextMode)
      setErrorMessage(null)
      setSuccessMessage(null)
      triggerUnlockBurst(nextMode)
      haptics("confirm")
      if (nextMode === "builtin") {
        setTimeout(() => tokenInputRef.current?.focus(), 120)
      }
      return
    }

    setTapCount(nextCount)
    tapResetTimerRef.current = setTimeout(() => {
      setTapCount(0)
    }, SECRET_TAP_WINDOW_MS)
  }

  function switchToCustom() {
    if (submitting) return
    setMode("custom")
    setTapCount(0)
    setJustUnlockedBuiltin(false)
    setErrorMessage(null)
    setSuccessMessage(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return

    const targetEndpoint = isBuiltin ? builtinEndpoint : endpoint.trim()
    const trimmedToken = token.trim()

    if (!isBuiltin && !isValidProxyEndpoint(targetEndpoint)) {
      setErrorMessage(t("errorEndpointRequired"))
      setSuccessMessage(null)
      haptics("reject")
      return
    }

    if (isBuiltin && trimmedToken.length === 0) {
      setErrorMessage(t("errorTokenRequired"))
      setSuccessMessage(null)
      haptics("reject")
      return
    }

    if (preview) {
      onSuccess?.()
      return
    }

    setSubmitting(true)
    setErrorMessage(null)
    setSuccessMessage(null)

    try {
      const result = await verifyProxy(targetEndpoint, trimmedToken)
      if (result.outcome === "ok") {
        onSave({
          mode,
          endpoint: isBuiltin ? "" : targetEndpoint,
          token: trimmedToken,
        })
        haptics("confirm")
        if (variant === "settings") {
          setSuccessMessage(t("savedSuccess"))
        }
        onSuccess?.()
        return
      }
      haptics("reject")
      setErrorMessage(
        result.outcome === "unauthorized" ? t("errorUnauthorized") : t("errorNetwork")
      )
    } finally {
      setSubmitting(false)
    }
  }

  function handleClear() {
    if (submitting || !onClear) return
    onClear()
    setMode("custom")
    setEndpoint("")
    setToken("")
    setErrorMessage(null)
    setSuccessMessage(t("clearedSuccess"))
    haptics("confirm")
  }

  const tapProgress = tapCount / SECRET_TAP_TARGET
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - tapProgress)
  const tapRotation = tapCount > 0 ? tapCount * 14 : 0
  const tapScale = tapCount > 0 ? 1 + tapCount * 0.025 : 1

  return (
    <div className="space-y-5">
      <style>{EDGE_PROXY_ANIMATION_STYLE}</style>

      <div className="flex items-start gap-3.5">
        <button
          type="button"
          onClick={handleSecretIconTap}
          data-edge-proxy-emblem=""
          data-mode={mode}
          data-tap-count={tapCount}
          aria-label={t("title")}
          className={cn(
            "relative flex size-11 shrink-0 cursor-default items-center justify-center rounded-2xl transition-colors duration-300 select-none focus:outline-none",
            isBuiltin
              ? "bg-primary/14 text-primary dark:bg-primary/20"
              : "bg-primary/10 text-primary/85 dark:bg-primary/14 dark:text-primary/90"
          )}
        >
          {burstKey > 0 && (
            <>
              <span
                key={`ripple-${burstKey}`}
                data-ep-ripple=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-2xl border border-primary/50"
              />
              {SPARK_ANGLES.map((angle) => (
                <span
                  key={`spark-${burstKey}-${angle}`}
                  data-ep-spark=""
                  aria-hidden="true"
                  style={{ ["--ep-angle" as string]: angle }}
                  className="pointer-events-none absolute top-1/2 left-1/2 size-1.5 rounded-full bg-primary/80"
                />
              ))}
            </>
          )}

          <svg
            viewBox="0 0 44 44"
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-0 size-11 -rotate-90 transition-opacity duration-200",
              tapCount > 0 ? "opacity-100" : "opacity-0"
            )}
          >
            <circle
              cx="22"
              cy="22"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeDashoffset}
              className="text-primary transition-[stroke-dashoffset] duration-200 ease-out"
            />
          </svg>

          <span
            data-ep-pop={popping ? "" : undefined}
            style={
              !popping && tapCount > 0
                ? { transform: `scale(${tapScale}) rotate(${tapRotation}deg)` }
                : undefined
            }
            className="relative flex items-center justify-center transition-transform duration-200 ease-out"
          >
            {isBuiltin ? <Sparkles className="size-5" /> : <Globe className="size-5" />}
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {variant === "onboarding" ? (
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                {t("title")}
              </h1>
            ) : (
              <h2 className="text-base font-semibold text-foreground">{t("title")}</h2>
            )}
            {isBuiltin && (
              <Badge
                variant="secondary"
                data-edge-proxy-builtin-badge=""
                className="bg-primary/12 text-primary dark:bg-primary/18"
              >
                {t("builtinBadge")}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {isBuiltin
              ? justUnlockedBuiltin
                ? t("builtinUnlocked")
                : t("builtinDesc")
              : variant === "onboarding"
                ? t("onboardingDesc")
                : lastAuthError
                  ? t("statusAuthExpired")
                  : hasSavedConfig
                    ? initialMode === "builtin"
                      ? t("statusConfiguredBuiltin")
                      : t("statusConfiguredCustom")
                    : t("statusUnconfigured")}
          </p>
        </div>
      </div>

      {variant === "settings" && lastAuthError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <span>{t("statusAuthExpired")}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div
          className={cn(
            "grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
            isBuiltin ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
          )}
        >
          <div className="overflow-hidden">
            <div className="space-y-1.5 px-0.5 pb-1">
              <label
                htmlFor={`edge-proxy-endpoint-${variant}`}
                className="block text-sm font-medium text-foreground"
              >
                {t("endpointLabel")}
              </label>
              <Input
                id={`edge-proxy-endpoint-${variant}`}
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={submitting || isBuiltin}
                tabIndex={isBuiltin ? -1 : undefined}
                value={endpoint}
                onChange={(event) => {
                  setEndpoint(event.target.value)
                  if (errorMessage) setErrorMessage(null)
                  if (successMessage) setSuccessMessage(null)
                }}
                placeholder={t("endpointPlaceholder")}
                className="h-11 rounded-xl"
              />
              <p className="text-xs text-muted-foreground">{t("endpointHint")}</p>
            </div>
          </div>
        </div>

        <div className="space-y-1.5 px-0.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`edge-proxy-token-${variant}`}
              className="flex items-center gap-1.5 text-sm font-medium text-foreground"
            >
              <KeyRound className="size-3.5 text-muted-foreground" />
              <span>{t("tokenLabel")}</span>
            </label>
            {isBuiltin && (
              <button
                type="button"
                onClick={switchToCustom}
                disabled={submitting}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <RotateCcw className="size-3" />
                <span>{t("builtinSwitchBack")}</span>
              </button>
            )}
          </div>
          <Input
            ref={tokenInputRef}
            id={`edge-proxy-token-${variant}`}
            type="password"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={submitting}
            value={token}
            onChange={(event) => {
              setToken(event.target.value)
              if (errorMessage) setErrorMessage(null)
              if (successMessage) setSuccessMessage(null)
            }}
            placeholder={isBuiltin ? t("builtinTokenPlaceholder") : t("tokenPlaceholder")}
            className="h-11 rounded-xl"
          />
        </div>

        {errorMessage && (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage}
          </p>
        )}

        {successMessage && (
          <p className="flex items-center gap-1.5 text-sm text-primary">
            <CheckCircle2 className="size-4 shrink-0" />
            <span>{successMessage}</span>
          </p>
        )}

        <div className="flex flex-col gap-2.5 pt-1">
          <Button
            type="submit"
            disabled={submitting}
            className={cn(
              "group h-11 w-full rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
            )}
          >
            {submitting ? (
              <>
                <Spinner className="size-4" />
                <span>{t("verifying")}</span>
              </>
            ) : variant === "onboarding" ? (
              <>
                <span>{t("verifyAndContinue")}</span>
                <ArrowRight
                  data-icon="inline-end"
                  className="size-4 transition-transform duration-200 group-hover:translate-x-1"
                />
              </>
            ) : (
              <span>{t("verifyAndSave")}</span>
            )}
          </Button>

          {variant === "onboarding" && onSkip && (
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              onClick={onSkip}
              className="h-10 w-full rounded-xl text-muted-foreground hover:text-foreground"
            >
              {t("skipForNow")}
            </Button>
          )}

          {variant === "settings" && hasSavedConfig && onClear && (
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={handleClear}
              className="h-10 w-full rounded-xl text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-4" />
              <span>{t("clearConfig")}</span>
            </Button>
          )}
        </div>
      </form>

      {!isBuiltin && (
        <div className="pt-1">
          <a
            href={docsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-primary"
          >
            <ExternalLink className="size-3.5" />
            <span>{t("docsLink")}</span>
          </a>
        </div>
      )}
    </div>
  )
}
