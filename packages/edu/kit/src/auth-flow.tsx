import { useMemo, useRef, useState, useEffect, type FormEvent, type ReactNode } from "react"
import { ArrowLeft, ArrowRight, Eye, EyeOff, RefreshCw, ShieldCheck } from "lucide-react"
import { toast } from "sonner"
import type { AuthSlice, MfaMethod, MfaMethodInfo, WechatQrPollResult } from "@orahako/academic-sdk"
import { defineDictionary } from "@orahako/sdk"
import { blurActiveElement, Button, cn, Input, Spinner } from "@orahako/ui-primitives"

export const authFlowDictionary = defineDictionary({
  zh: {
    login: {
      title: "酸橙盒",
      subtitle: "使用校园统一身份认证账号登录",
      heading: "登录账号",
      method: "登录方式",
      methodWeb: "Web",
      usernameLabel: "学号",
      usernamePlaceholder: "请输入学号",
      passwordLabel: "密码",
      passwordPlaceholder: "请输入密码",
      showPassword: "显示密码",
      hidePassword: "隐藏密码",
      captchaLabel: "验证码",
      captchaPlaceholder: "请输入验证码",
      captchaRefreshHint: "点击刷新验证码",
      remember: "记住密码",
      submit: "继续登录",
      loggingIn: "登录中...",
      mfaRequired: "需要完成二次验证",
      mfaHeading: "二次验证",
      mfaDescription: "为保障账号安全，请选择验证方式并输入验证码",
      mfaMethod: "验证方式",
      mfaMethodCpdaily: "今日校园",
      mfaMethodSms: "短信",
      mfaMethodWechat: "微信扫码",
      mfaRequest: "获取验证码",
      mfaRequesting: "发送中...",
      mfaResend: "已发送 ({seconds}s)",
      mfaSent: "验证码已发送至",
      mfaSentCpdailyApp: "今日校园 App",
      mfaCodeLabel: "验证码",
      mfaCodePlaceholder: "请输入验证码",
      mfaVerify: "验证并登录",
      mfaVerifying: "验证中...",
      mfaBack: "返回修改账号",
      mfaWechatOpen: "获取二维码",
      mfaWechatOpening: "正在获取二维码...",
      mfaWechatWaiting: "请使用其他设备微信扫码",
      mfaWechatScanned: "已扫码，请在微信中确认登录",
      mfaWechatConfirmed: "微信认证成功",
      mfaWechatFailed: "微信认证失败",
      mfaWechatExpired: "二维码已失效，请重新获取",
      mfaWechatRetry: "重新获取",
      errorMfaRequestFailed: "获取验证码失败",
      errorMfaWechatFailed: "微信认证失败，请重试",
      loginSuccess: "登录成功",
      errorMissingCredentials: "请输入学号和密码",
      errorLoginFailed: "登录失败，请检查学号、密码与验证码",
      errorCaptchaRequired: "请输入验证码",
      errorMfaVerifyFailed: "MFA 验证失败",
      errorProviderUnavailable: "当前选择的学校暂无可用登录服务",
      errorRateLimitInterval: "登录过于频繁，请 {seconds} 秒后再试",
      errorRateLimitWindow: "15分钟内登录次数已达上限，请 {minutes}:{seconds} 后再试",
      retryAfter: "{seconds} 秒后可重试",
      skipRateLimit: "仍然登录",
    },
  },
  en: {
    login: {
      title: "Orahako",
      subtitle: "Sign in with your campus identity account",
      heading: "Sign In",
      method: "Sign-in method",
      methodWeb: "Web",
      usernameLabel: "Student ID",
      usernamePlaceholder: "Enter student ID",
      passwordLabel: "Password",
      passwordPlaceholder: "Enter password",
      showPassword: "Show password",
      hidePassword: "Hide password",
      captchaLabel: "Captcha",
      captchaPlaceholder: "Enter captcha",
      captchaRefreshHint: "Click to refresh captcha",
      remember: "Remember password",
      submit: "Continue",
      loggingIn: "Signing in...",
      mfaRequired: "Two-factor verification required",
      mfaHeading: "Verification",
      mfaDescription: "Choose a verification method to complete sign in",
      mfaMethod: "Method",
      mfaMethodCpdaily: "Cpdaily",
      mfaMethodSms: "SMS",
      mfaMethodWechat: "WeChat QR",
      mfaRequest: "Send Code",
      mfaRequesting: "Sending...",
      mfaResend: "Sent ({seconds}s)",
      mfaSent: "Code sent to",
      mfaSentCpdailyApp: "Cpdaily App",
      mfaCodeLabel: "Verification Code",
      mfaCodePlaceholder: "Enter verification code",
      mfaVerify: "Verify & Sign In",
      mfaVerifying: "Verifying...",
      mfaBack: "Back to account",
      mfaWechatOpen: "Generate QR Code",
      mfaWechatOpening: "Loading QR code...",
      mfaWechatWaiting: "Scan with WeChat on another device",
      mfaWechatScanned: "Scanned. Confirm in WeChat",
      mfaWechatConfirmed: "WeChat verified",
      mfaWechatFailed: "WeChat verification failed",
      mfaWechatExpired: "QR code expired. Generate a new one",
      mfaWechatRetry: "Reload",
      errorMfaRequestFailed: "Failed to request verification code",
      errorMfaWechatFailed: "WeChat verification failed, please retry",
      loginSuccess: "Signed in",
      errorMissingCredentials: "Please enter your student ID and password",
      errorLoginFailed: "Login failed. Check your student ID, password, and captcha",
      errorCaptchaRequired: "Please enter the captcha",
      errorMfaVerifyFailed: "MFA verification failed",
      errorProviderUnavailable: "No login provider is available for the selected school",
      errorRateLimitInterval: "Too many login attempts. Please try again in {seconds}s",
      errorRateLimitWindow:
        "Login limit reached (3 per 15 min). Please try again in {minutes}:{seconds}",
      retryAfter: "Retry in {seconds}s",
      skipRateLimit: "Login anyway",
    },
  },
})

export type AuthFlowDictionary = typeof authFlowDictionary
export type AuthFlowTranslator = (
  key: `login.${keyof AuthFlowDictionary["zh"]["login"] & string}`,
  params?: Readonly<Record<string, string | number>>
) => string

export interface AuthCredentialFieldsProps {
  readonly t: AuthFlowTranslator
  readonly idPrefix: string
  readonly username: string
  readonly password: string
  readonly captcha: string
  readonly needsCaptcha: boolean
  readonly captchaUrl: string | null
  readonly disabled?: boolean
  readonly onUsernameChange: (value: string) => void
  readonly onPasswordChange: (value: string) => void
  readonly onCaptchaChange: (value: string) => void
  readonly onUsernameBlur?: () => void
  readonly onCaptchaRefresh?: () => void
}

const focusLine = (
  <span
    aria-hidden="true"
    className="pointer-events-none absolute right-0 -bottom-px left-0 h-[1.5px] origin-left scale-x-0 bg-primary transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-focus-within:scale-x-100"
  />
)

export function AuthCredentialFields({
  t,
  idPrefix,
  username,
  password,
  captcha,
  needsCaptcha,
  captchaUrl,
  disabled,
  onUsernameChange,
  onPasswordChange,
  onCaptchaChange,
  onUsernameBlur,
  onCaptchaRefresh,
}: AuthCredentialFieldsProps) {
  const [showPassword, setShowPassword] = useState(false)
  const usernameId = `${idPrefix}-username`
  const passwordId = `${idPrefix}-password`
  const captchaId = `${idPrefix}-captcha`

  return (
    <>
      <div data-login-field="" style={{ animationDelay: "60ms" }} className="group relative">
        <label
          htmlFor={usernameId}
          className="mb-1.5 block text-xs font-medium text-muted-foreground transition-colors group-focus-within:text-foreground"
        >
          {t("login.usernameLabel")}
        </label>
        <div className="relative border-b border-border">
          <Input
            id={usernameId}
            value={username}
            disabled={disabled}
            onChange={(event) => onUsernameChange(event.target.value)}
            placeholder={t("login.usernamePlaceholder")}
            autoComplete="username"
            onBlur={onUsernameBlur}
            className="h-10 rounded-none border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
          />
          {focusLine}
        </div>
      </div>

      <div data-login-field="" style={{ animationDelay: "120ms" }} className="group relative">
        <label
          htmlFor={passwordId}
          className="mb-1.5 block text-xs font-medium text-muted-foreground transition-colors group-focus-within:text-foreground"
        >
          {t("login.passwordLabel")}
        </label>
        <div className="relative flex items-center border-b border-border">
          <Input
            id={passwordId}
            type={showPassword ? "text" : "password"}
            value={password}
            disabled={disabled}
            onChange={(event) => onPasswordChange(event.target.value)}
            placeholder={t("login.passwordPlaceholder")}
            autoComplete="current-&#112;assword"
            className="h-10 flex-1 rounded-none border-0 bg-transparent px-0 pr-9 text-base shadow-none focus-visible:ring-0"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => setShowPassword((previous) => !previous)}
            aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
            className="absolute right-0 flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
          >
            {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
          {focusLine}
        </div>
      </div>

      {needsCaptcha && captchaUrl && (
        <div data-login-field="" style={{ animationDelay: "160ms" }} className="group relative">
          <label
            htmlFor={captchaId}
            className="mb-2 block text-xs font-medium text-muted-foreground transition-colors group-focus-within:text-foreground"
          >
            {t("login.captchaLabel")}
          </label>
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-border p-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={captchaUrl}
              alt={t("login.captchaRefreshHint")}
              className="h-10 cursor-pointer rounded-md object-contain transition-opacity hover:opacity-80"
              onClick={onCaptchaRefresh}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={onCaptchaRefresh}
              aria-label={t("login.captchaRefreshHint")}
              className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"
            >
              <RefreshCw className="size-4" />
            </button>
          </div>
          <div className="relative border-b border-border">
            <Input
              id={captchaId}
              value={captcha}
              disabled={disabled}
              onChange={(event) => onCaptchaChange(event.target.value)}
              placeholder={t("login.captchaPlaceholder")}
              className="h-10 rounded-none border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
            />
            {focusLine}
          </div>
        </div>
      )}
    </>
  )
}

export interface AuthSubmitButtonProps {
  readonly t: AuthFlowTranslator
  readonly loading: boolean
  readonly disabled?: boolean
  readonly countdown?: number
}

export function AuthSubmitButton({ t, loading, disabled, countdown = 0 }: AuthSubmitButtonProps) {
  return (
    <Button
      type="submit"
      disabled={disabled || loading || countdown > 0}
      className="group h-12 w-full rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
    >
      {loading && <Spinner data-icon="inline-start" />}
      <span>
        {loading
          ? t("login.loggingIn")
          : countdown > 0
            ? t("login.retryAfter", { seconds: countdown })
            : t("login.submit")}
      </span>
      {!loading && countdown <= 0 && (
        <ArrowRight
          data-icon="inline-end"
          className="size-4 transition-transform duration-200 group-hover:translate-x-1"
        />
      )}
    </Button>
  )
}

export interface VerificationStepProps {
  readonly t: AuthFlowTranslator
  readonly username: string
  readonly onBack: () => void
  readonly children: ReactNode
  readonly heading?: string
  readonly description?: string
  readonly backLabel?: string
  readonly backDisabled?: boolean
}

export function VerificationStep({
  t,
  username,
  onBack,
  children,
  heading,
  description,
  backLabel,
  backDisabled,
}: VerificationStepProps) {
  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-2 border-b border-border pb-3">
        <button
          type="button"
          onClick={onBack}
          disabled={backDisabled}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
        >
          <ArrowLeft className="size-3.5" />
          <span>{backLabel ?? t("login.mfaBack")}</span>
        </button>
        <span className="truncate font-mono text-xs text-muted-foreground">{username}</span>
      </div>

      <div className="mb-6">
        <div className="mb-1.5 flex items-center gap-2">
          <ShieldCheck className="size-5 text-foreground" />
          <h1 className="text-2xl font-semibold tracking-tight">
            {heading ?? t("login.mfaHeading")}
          </h1>
        </div>
        <p className="text-sm text-muted-foreground">{description ?? t("login.mfaDescription")}</p>
      </div>
      {children}
    </>
  )
}

const MFA_COUNTDOWN_SECONDS = 120
const MFA_WECHAT_MAX_FAILURES = 5
const MFA_WECHAT_DEFAULT_BACKOFF_MS = 2000

export interface VerificationCodeFormProps {
  readonly t: AuthFlowTranslator
  readonly onRequest: () => Promise<string | void>
  readonly onSubmit: (code: string) => Promise<void> | void
  readonly onSubmittingChange?: (submitting: boolean) => void
  readonly idPrefix?: string
  readonly submitDisabled?: boolean
}

export function VerificationCodeForm({
  t,
  onRequest,
  onSubmit,
  onSubmittingChange,
  idPrefix = "orahako-login",
  submitDisabled = false,
}: VerificationCodeFormProps) {
  const [code, setCode] = useState("")
  const [sentHint, setSentHint] = useState("")
  const [requesting, setRequesting] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const requestingRef = useRef(false)

  useEffect(() => {
    if (countdown <= 0) return
    const timer = setInterval(() => {
      setCountdown((current) => {
        if (current <= 1) {
          clearInterval(timer)
          return 0
        }
        return current - 1
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [countdown])

  async function handleRequest() {
    if (countdown > 0 || requestingRef.current) return
    requestingRef.current = true
    setRequesting(true)
    try {
      const hint = await onRequest()
      setSentHint(hint || "")
      setCountdown(MFA_COUNTDOWN_SECONDS)
    } catch (error) {
      const message = error instanceof Error ? error.message : ""
      toast.error(message || t("login.errorMfaRequestFailed"))
    } finally {
      setRequesting(false)
      requestingRef.current = false
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!code || submitDisabled || submitting) return
    blurActiveElement()
    setSubmitting(true)
    onSubmittingChange?.(true)
    try {
      await onSubmit(code)
    } catch (error) {
      const message = error instanceof Error ? error.message : ""
      toast.error(message || t("login.errorMfaVerifyFailed"))
    } finally {
      setSubmitting(false)
      onSubmittingChange?.(false)
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5">
      <div>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleRequest()}
          disabled={requesting || countdown > 0}
          className="h-10 w-full rounded-xl"
        >
          {requesting && <Spinner data-icon="inline-start" />}
          {countdown > 0
            ? t("login.mfaResend", { seconds: countdown })
            : requesting
              ? t("login.mfaRequesting")
              : t("login.mfaRequest")}
        </Button>
        {sentHint && (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("login.mfaSent")} {sentHint}
          </p>
        )}
      </div>

      <div className="group relative">
        <label
          htmlFor={`${idPrefix}-mfa-code`}
          className="mb-1.5 block text-xs font-medium text-muted-foreground transition-colors group-focus-within:text-foreground"
        >
          {t("login.mfaCodeLabel")}
        </label>
        <div className="relative border-b border-border">
          <Input
            id={`${idPrefix}-mfa-code`}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t("login.mfaCodePlaceholder")}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            className="h-11 rounded-none border-0 bg-transparent px-0 font-mono text-lg tracking-[0.25em] shadow-none focus-visible:ring-0"
          />
          {focusLine}
        </div>
      </div>

      <Button
        type="submit"
        disabled={!code || submitDisabled || submitting}
        className="group h-12 w-full rounded-xl bg-primary text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.985]"
      >
        {submitting && <Spinner data-icon="inline-start" />}
        <span>{submitting ? t("login.mfaVerifying") : t("login.mfaVerify")}</span>
        {!submitting && (
          <ArrowRight
            data-icon="inline-end"
            className="size-4 transition-transform duration-200 group-hover:translate-x-1"
          />
        )}
      </Button>
    </form>
  )
}

type WechatPollUiStatus = "idle" | "initiating" | "waiting" | "scanned" | "confirmed" | "error"

function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  const { promise, resolve } = Promise.withResolvers<void>()
  const onAbort = () => {
    clearTimeout(timer)
    resolve()
  }
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", onAbort)
    resolve()
  }, ms)
  signal.addEventListener("abort", onAbort, { once: true })
  return promise
}

function renderMfaMethodLabel(method: MfaMethod, t: AuthFlowTranslator): string {
  if (method === "weixin") return t("login.mfaMethodWechat")
  if (method === "cpdaily") return t("login.mfaMethodCpdaily")
  if (method === "sms") return t("login.mfaMethodSms")
  return method
}

export interface MfaFlowProps {
  readonly auth: Pick<
    AuthSlice,
    "requestMfaCode" | "submitMfaCode" | "wechatMfa" | "discoverMfaMethods"
  >
  readonly username: string
  readonly isTablet: boolean
  readonly t: AuthFlowTranslator
  readonly onBack: () => void
  readonly onComplete: (credential: string) => Promise<void> | void
  readonly onSubmittingChange?: (submitting: boolean) => void
}

export function MfaFlow({
  auth,
  username,
  isTablet,
  t,
  onBack,
  onComplete,
  onSubmittingChange,
}: MfaFlowProps) {
  const showWechatMfa = Boolean(isTablet && auth.wechatMfa !== undefined)
  const [mfaMethod, setMfaMethod] = useState<MfaMethod>(showWechatMfa ? "weixin" : "cpdaily")
  const [mfaMethodCode, setMfaMethodCode] = useState("")
  const [mfaHint, setMfaHint] = useState("")
  const [mfaSubmitting, setMfaSubmitting] = useState(false)
  const [wechatStatus, setWechatStatus] = useState<WechatPollUiStatus>("idle")
  const [wechatError, setWechatError] = useState("")
  const [qrImageUrl, setQrImageUrl] = useState("")
  const [discoveredMethods, setDiscoveredMethods] = useState<readonly MfaMethodInfo[] | null>(null)
  const pollGenRef = useRef(0)
  const pollAbortRef = useRef<AbortController | null>(null)

  const defaultMfaMethods = useMemo<readonly MfaMethod[]>(
    () => (showWechatMfa ? ["weixin", "cpdaily", "sms"] : ["cpdaily", "sms"]),
    [showWechatMfa]
  )
  const availableMfaMethods = useMemo<readonly MfaMethod[]>(() => {
    const usable = discoveredMethods?.filter(
      (item) => item.available && (showWechatMfa || item.method !== "weixin")
    )
    if (!usable || usable.length === 0) return defaultMfaMethods
    return usable.map((item) => item.method)
  }, [defaultMfaMethods, discoveredMethods, showWechatMfa])
  const activeMfaMethod = availableMfaMethods.includes(mfaMethod)
    ? mfaMethod
    : (availableMfaMethods[0] ?? mfaMethod)
  const isWechatMethod = activeMfaMethod === "weixin"

  function stopWechatPolling(): void {
    pollGenRef.current += 1
    pollAbortRef.current?.abort()
    pollAbortRef.current = null
  }

  useEffect(() => {
    return () => stopWechatPolling()
  }, [])

  useEffect(() => {
    if (activeMfaMethod !== "weixin") stopWechatPolling()
  }, [activeMfaMethod])

  useEffect(() => {
    const discover = auth.discoverMfaMethods
    if (!discover) return
    let cancelled = false
    discover()
      .then((items) => {
        if (!cancelled && items.length > 0) setDiscoveredMethods(items)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [auth.discoverMfaMethods])

  useEffect(() => {
    if (activeMfaMethod === mfaMethod) return
    setMfaMethodCode("")
    setMfaHint("")
  }, [activeMfaMethod, mfaMethod])

  function handleBack() {
    stopWechatPolling()
    onBack()
  }

  function handleMfaMethodChange(nextMethod: MfaMethod) {
    if (nextMethod === mfaMethod) return
    stopWechatPolling()
    setMfaMethod(nextMethod)
    setMfaMethodCode("")
    setMfaHint("")
    setWechatStatus("idle")
    setWechatError("")
    setQrImageUrl("")
  }

  async function handleRequestMfaCode(): Promise<string> {
    if (!auth.requestMfaCode) throw new Error(t("login.errorMfaRequestFailed"))
    const challenge = await auth.requestMfaCode({ username, method: activeMfaMethod })
    setMfaHint(challenge.mobileHint)
    setMfaMethodCode(challenge.methodCode)
    return challenge.mobileHint || t("login.mfaSentCpdailyApp")
  }

  async function handleMfaSubmit(code: string) {
    if (!mfaMethodCode || isWechatMethod || !auth.submitMfaCode) {
      throw new Error(t("login.errorMfaVerifyFailed"))
    }
    const credential = await auth.submitMfaCode({
      challenge: {
        method: activeMfaMethod,
        methodCode: mfaMethodCode,
        mobileHint: mfaHint,
        username,
      },
      code,
    })
    await onComplete(credential)
  }

  function handleSubmittingChange(submitting: boolean) {
    setMfaSubmitting(submitting)
    onSubmittingChange?.(submitting)
  }

  async function handleWechatOpen() {
    if (!username) return
    const wechat = auth.wechatMfa
    if (!wechat) {
      setWechatStatus("idle")
      setMfaMethod("sms")
      return
    }

    setWechatStatus("initiating")
    setWechatError("")

    const gen = ++pollGenRef.current
    const abort = new AbortController()
    pollAbortRef.current = abort

    try {
      const ctx = await wechat.initiateWechatMfa()
      if (gen !== pollGenRef.current) return

      setQrImageUrl(ctx.qrImageUrl)
      setWechatStatus("waiting")

      let lastErrcode: number | undefined
      let consecutiveFailures = 0

      while (gen === pollGenRef.current) {
        let result: WechatQrPollResult
        try {
          result = await wechat.pollWechatMfaQr(ctx.uuid, lastErrcode, abort.signal)
        } catch {
          if (gen !== pollGenRef.current || abort.signal.aborted) return
          consecutiveFailures += 1
          if (consecutiveFailures >= MFA_WECHAT_MAX_FAILURES) {
            setWechatStatus("error")
            setWechatError(t("login.errorMfaWechatFailed"))
            return
          }
          await delayWithAbort(MFA_WECHAT_DEFAULT_BACKOFF_MS, abort.signal)
          continue
        }

        if (gen !== pollGenRef.current) return
        consecutiveFailures = 0

        if (result.status === "confirmed" && result.code) {
          setWechatStatus("confirmed")
          stopWechatPolling()

          try {
            const credential = await wechat.completeWechatMfa(result.code, ctx.state)
            await onComplete(credential)
          } catch (error) {
            const message = error instanceof Error ? error.message : ""
            setWechatStatus("error")
            setWechatError(message || t("login.errorMfaWechatFailed"))
          }
          return
        }

        if (result.status === "expired") {
          setWechatStatus("error")
          setWechatError(t("login.mfaWechatExpired"))
          stopWechatPolling()
          return
        }

        if (result.status === "scanned") {
          setWechatStatus("scanned")
          lastErrcode = result.errcode ?? 404
        } else {
          setWechatStatus("waiting")
          if (result.errcode === 403) lastErrcode = 403
        }
      }
    } catch (error) {
      if (gen !== pollGenRef.current) return
      const message = error instanceof Error ? error.message : ""
      setWechatStatus("error")
      setWechatError(message || t("login.errorMfaWechatFailed"))
    }
  }

  function handleWechatRetry() {
    stopWechatPolling()
    setWechatStatus("idle")
    setWechatError("")
    setQrImageUrl("")
  }

  return (
    <VerificationStep t={t} username={username} onBack={handleBack} backDisabled={mfaSubmitting}>
      <div className="mb-6">
        <p className="mb-2 text-xs font-medium text-muted-foreground">{t("login.mfaMethod")}</p>
        <div
          role="radiogroup"
          aria-label={t("login.mfaMethod")}
          className="grid gap-1 rounded-xl border border-border p-1"
          style={{
            gridTemplateColumns: `repeat(${availableMfaMethods.length}, minmax(0, 1fr))`,
          }}
        >
          {availableMfaMethods.map((methodItem) => {
            const active = activeMfaMethod === methodItem
            const translated = renderMfaMethodLabel(methodItem, t)
            const label =
              translated === methodItem
                ? (discoveredMethods?.find((item) => item.method === methodItem)?.name ??
                  methodItem)
                : translated
            return (
              <button
                key={methodItem}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleMfaMethodChange(methodItem)}
                className={cn(
                  "h-9 rounded-lg text-xs font-medium transition-colors",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      {isWechatMethod ? (
        <div className="space-y-4">
          {wechatStatus === "idle" && (
            <Button
              type="button"
              onClick={() => void handleWechatOpen()}
              className="h-11 w-full rounded-xl bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {t("login.mfaWechatOpen")}
            </Button>
          )}

          {wechatStatus === "initiating" && (
            <Button type="button" disabled className="h-11 w-full rounded-xl">
              <Spinner data-icon="inline-start" />
              {t("login.mfaWechatOpening")}
            </Button>
          )}

          {(wechatStatus === "waiting" || wechatStatus === "scanned") && (
            <div className="flex flex-col items-center gap-4 rounded-2xl border border-border p-5">
              {qrImageUrl && (
                <div className="rounded-xl border border-border bg-white p-2.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qrImageUrl} alt="WeChat QR" className="size-40 rounded-md" />
                </div>
              )}
              <p className="text-center text-xs text-muted-foreground">
                {wechatStatus === "scanned"
                  ? t("login.mfaWechatScanned")
                  : t("login.mfaWechatWaiting")}
              </p>
            </div>
          )}

          {wechatStatus === "confirmed" && (
            <p className="rounded-xl border border-border px-3 py-2.5 text-center text-xs text-foreground">
              {t("login.mfaWechatConfirmed")}
            </p>
          )}

          {wechatStatus === "error" && (
            <div className="space-y-3">
              <p className="rounded-xl border border-destructive/40 px-3 py-2 text-xs text-destructive">
                {wechatError || t("login.mfaWechatFailed")}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={handleWechatRetry}
                className="h-10 w-full rounded-xl"
              >
                {t("login.mfaWechatRetry")}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <VerificationCodeForm
          key={activeMfaMethod}
          t={t}
          onRequest={handleRequestMfaCode}
          onSubmit={handleMfaSubmit}
          onSubmittingChange={handleSubmittingChange}
          submitDisabled={!mfaMethodCode}
        />
      )}
    </VerificationStep>
  )
}
