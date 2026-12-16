import { useEffect, useState } from "react"
import type { DerivedComponentProps, SlotComponent } from "@orahako/sdk"
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Progress,
  Switch,
} from "@orahako/ui-primitives"
import type {
  HapAction,
  HapRequest,
  HapResult,
  HarmonyInstallerInfo,
  PluginUpdateService,
} from "./contract"
import type { UpdaterDictionary } from "./dictionary"

type DebugProps = DerivedComponentProps<
  Record<string, never>,
  UpdaterDictionary,
  undefined,
  undefined,
  { readonly updater: PluginUpdateService }
>

const resultKeys = {
  installed: "hapInstalled",
  launchFailed: "hapLaunchFailed",
  saved: "hapSaved",
  cancelled: "hapCancelled",
  failed: "hapFailed",
  unavailable: "hapUnavailable",
  unconfirmed: "hapUnconfirmed",
  missingAsset: "hapMissingAsset",
  invalidAsset: "hapInvalid",
  downloadFailed: "errorDownload",
  saveFailed: "hapSaveFailed",
  busy: "hapBusy",
  noUpdate: "upToDate",
} as const satisfies Record<HapResult["status"], keyof UpdaterDictionary["zh"]>

function useInstaller(updater: PluginUpdateService) {
  const [installer, setInstaller] = useState<HarmonyInstallerInfo>()
  useEffect(() => {
    let mounted = true
    void updater.getHarmonyInstallerInfo().then((info) => {
      if (mounted) setInstaller(info)
    })
    return () => {
      mounted = false
    }
  }, [updater])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const change = async (enabled: boolean) => {
    setBusy(true)
    setFailed(false)
    try {
      setInstaller(await updater.setHarmonyInstallerEnabled(enabled))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return { installer, setInstaller, busy, failed, change }
}

export const HarmonyInstallerSetting: SlotComponent<DebugProps> = ({ t, updater }) => (
  <InstallerConsent t={t} state={useInstaller(updater)} />
)

function InstallerConsent({
  t,
  state,
  disabled = false,
}: {
  t: DebugProps["t"]
  state: ReturnType<typeof useInstaller>
  disabled?: boolean
}) {
  const { installer, busy, failed, change } = state
  if (installer?.status === "unsupported") return null
  return (
    <div className="flex items-center gap-3 py-3" data-hap-installer-setting="">
      <div className="flex-1 space-y-1">
        <p className="text-sm font-medium">{t("hapConsent")}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{t("hapConsentDesc")}</p>
        {installer?.permission === "denied" && (
          <p className="text-xs text-destructive">{t("hapPermissionDenied")}</p>
        )}
        {failed && (
          <p role="alert" className="text-xs text-destructive">
            {t("hapConsentFailed")}
          </p>
        )}
      </div>
      <Switch
        aria-label={t("hapConsent")}
        checked={installer?.enabled ?? false}
        disabled={
          disabled ||
          !installer ||
          busy ||
          (installer.permission === "denied" && !installer.enabled)
        }
        onCheckedChange={(value) => void change(value)}
      />
    </div>
  )
}

function installerLabel(
  t: DebugProps["t"],
  installer: HarmonyInstallerInfo | undefined,
  debug: boolean
) {
  if (!installer) return t("checking")
  if (installer.status === "unsupported") return t("hapUnsupported")
  if (installer.status === "ready") {
    return installer.version ? t("hapReady", { version: installer.version }) : t("hapLinkReady")
  }
  if (!debug) return null
  if (installer.permission === "denied") return null
  switch (installer.status) {
    case "missing":
      return t("hapMissing")
    case "disabled":
      return t("hapDisabled")
    case "denied":
      return t("hapQueryDenied")
    case "unavailable":
      return t("hapUnavailable")
    default:
      return t("hapUnknown")
  }
}

export function HapActions({
  updater,
  request,
  t,
  onBusyChange,
  onClose,
}: {
  updater: PluginUpdateService
  request: HapRequest
  t: DebugProps["t"]
  onBusyChange?: (busy: boolean) => void
  onClose?: () => void
}) {
  const state = useInstaller(updater)
  const { installer, setInstaller } = state
  const [active, setActive] = useState<HapAction>()
  const [progress, setProgress] = useState(0)
  const [result, setResult] = useState<HapResult>()
  const debug = request.mode === "test"
  const run = async (action: HapAction) => {
    if (active || state.busy) return
    setActive(action)
    setResult(undefined)
    setProgress(0)
    onBusyChange?.(true)
    try {
      if (debug && action === "install") {
        const current = await updater.getHarmonyInstallerInfo()
        setInstaller(current)
        if (current.status === "unsupported") return
        if (current.status !== "ready") {
          action = "save"
          setActive(action)
        }
      }
      const outcome = await updater.deliverHap(request, action, setProgress)
      setResult(outcome)
      if (outcome.status === "unavailable") {
        setInstaller(await updater.getHarmonyInstallerInfo())
      }
    } finally {
      setActive(undefined)
      onBusyChange?.(false)
    }
  }

  const ready = installer?.status === "ready"
  const supported = installer && installer.status !== "unsupported"
  const showInstall = debug || ready
  return (
    <div className="w-full space-y-3 text-sm">
      {debug && <InstallerConsent t={t} state={state} disabled={!!active} />}
      {debug && installer?.builtinVersion && (
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {t("hapSource", { version: installer.builtinVersion })}
        </p>
      )}
      <div role="status" className="space-y-2 text-xs text-muted-foreground">
        {installerLabel(t, installer, debug)}
        {debug && installer?.diagnostic && (
          <p className="font-mono wrap-anywhere">{installer.diagnostic}</p>
        )}
        {active &&
          (progress < 100 ? (
            <>
              <p>{t("downloadProgress", { percent: progress })}</p>
              <Progress value={progress} />
            </>
          ) : (
            <p>{t(active === "save" ? "hapSaving" : "hapWaiting")}</p>
          ))}
        {result && (
          <p className="wrap-anywhere">
            {t(resultKeys[result.status] ?? "errorUnknown")} {result.message}
          </p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {onClose && (
          <Button disabled={!!active} variant="outline" onClick={onClose}>
            {t(result ? "ok" : "skip")}
          </Button>
        )}
        {request.mode === "update" &&
          installer?.status === "unsupported" &&
          request.info.releaseUrl && (
            <Button asChild>
              <a
                href={request.info.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onClose}
              >
                {t("viewRelease")}
              </a>
            </Button>
          )}
        {supported && (
          <Button
            disabled={!!active || state.busy}
            variant={showInstall ? "outline" : "default"}
            onClick={() => void run("save")}
          >
            {t("hapSave")}
          </Button>
        )}
        {showInstall && (
          <Button
            disabled={!!active || state.busy || !supported}
            onClick={() => void run("install")}
          >
            {t(debug ? "hapTest" : "hapInstall")}
          </Button>
        )}
      </div>
    </div>
  )
}

export const HarmonyDebugPanel: SlotComponent<DebugProps> = ({ t, updater }) => (
  <Card data-debug-panel="harmony-installer">
    <CardHeader className="pb-2">
      <CardTitle className="text-sm">{t("hapDebug")}</CardTitle>
    </CardHeader>
    <CardContent>
      <HapActions t={t} updater={updater} request={{ mode: "test" }} />
    </CardContent>
  </Card>
)
