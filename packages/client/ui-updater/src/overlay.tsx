import { lazy, Suspense, useCallback, useState } from "react"
import type { DerivedComponentProps, SlotComponent } from "@orahako/sdk"

const LazyMarkdown = lazy(() => import("react-markdown"))
import type { PluginUpdateService } from "./contract"
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  markdownComponents,
  Progress,
} from "@orahako/ui-primitives"
import type { UpdaterDictionary } from "./dictionary"
import type { UpdaterRuntimeStore } from "./store"

type DialogPhase =
  "idle" | "downloading" | "downloaded" | "installing" | "opening" | "saving" | "error"
type FailedAction = "download" | "install" | "restart" | "save" | "open"

export interface UpdaterOverlayInject {
  readonly updater: PluginUpdateService
}

export type UpdaterOverlayProps = DerivedComponentProps<
  Record<string, never>,
  UpdaterDictionary,
  undefined,
  UpdaterRuntimeStore,
  UpdaterOverlayInject
>

export const UpdaterOverlay: SlotComponent<UpdaterOverlayProps> = (props) => {
  const { t, useStore, actions, updater } = props
  const updateInfo = useStore((s) => s.updateInfo)
  const showDialog = useStore((s) => s.showDialog)

  const [phase, setPhase] = useState<DialogPhase>("idle")
  const [progress, setProgress] = useState(0)
  const [errorMsg, setErrorMsg] = useState("")
  const [failedAction, setFailedAction] = useState<FailedAction>("download")
  const [packageSaved, setPackageSaved] = useState(false)
  const [deliveryNotice, setDeliveryNotice] = useState("")

  const nativeActions = updater.getNativePackageActions()
  const canDownloadNative = Boolean(updateInfo?.nativePackage && nativeActions.length > 0)
  const isShellFallback = Boolean(updateInfo?.shellUpdateRequired && !canDownloadNative)
  const isWebBundle = Boolean(!updateInfo?.shellUpdateRequired && updateInfo?.available)
  const isHarmonyPackage = canDownloadNative && updateInfo?.nativePackage?.kind === "hap"
  const isBusy =
    phase === "downloading" || phase === "installing" || phase === "opening" || phase === "saving"
  const canShowDialog =
    showDialog && updateInfo !== null && (canDownloadNative || isShellFallback || isWebBundle)

  const handleClose = useCallback(() => {
    actions.setShowDialog(false)
    setPhase("idle")
    setProgress(0)
    setErrorMsg("")
    setPackageSaved(false)
    setDeliveryNotice("")
  }, [actions])

  const handleDownload = useCallback(async () => {
    if (!updateInfo) return
    setPhase("downloading")
    setProgress(0)
    setPackageSaved(false)
    setDeliveryNotice("")
    try {
      if (canDownloadNative) {
        await updater.downloadNativePackage(updateInfo, setProgress)
      } else {
        await updater.downloadAndApply(updateInfo, setProgress)
      }
      setPhase("downloaded")
    } catch {
      setFailedAction("download")
      setErrorMsg(t("errorDownload"))
      setPhase("error")
    }
  }, [canDownloadNative, t, updateInfo, updater])

  const handleRestart = useCallback(async () => {
    try {
      await updater.applyAndRestart()
    } catch {
      setFailedAction("restart")
      setErrorMsg(t("errorUnknown"))
      setPhase("error")
    }
  }, [t, updater])

  const handleInstall = useCallback(async () => {
    setPhase("installing")
    try {
      await updater.deliverNativePackage("install")
      handleClose()
    } catch {
      setFailedAction("install")
      setErrorMsg(t("errorUnknown"))
      setPhase("error")
    }
  }, [handleClose, t, updater])

  const handleHarmonyDelivery = useCallback(
    async (action: "open" | "save") => {
      setPhase(action === "open" ? "opening" : "saving")
      setDeliveryNotice("")
      try {
        const result = await updater.deliverNativePackage(action)
        if (action === "open" && result.completed) {
          handleClose()
          return
        }
        if (action === "save" && result.completed) setPackageSaved(true)
        setPhase("downloaded")
      } catch {
        if (action === "open") {
          // Keep the verified package ready so the user can save it locally without re-downloading.
          setDeliveryNotice(t("openPackageUnavailable"))
          setPhase("downloaded")
          return
        }
        setFailedAction(action)
        setErrorMsg(t("errorUnknown"))
        setPhase("error")
      }
    },
    [handleClose, t, updater]
  )

  const retryFailedAction = useCallback(() => {
    switch (failedAction) {
      case "install":
        return handleInstall()
      case "restart":
        return handleRestart()
      case "save":
        return handleHarmonyDelivery("save")
      case "open":
        return handleHarmonyDelivery("open")
      default:
        return handleDownload()
    }
  }, [failedAction, handleDownload, handleHarmonyDelivery, handleInstall, handleRestart])

  const title =
    canDownloadNative || isShellFallback
      ? t("apkNewVersionTitle", { version: updateInfo?.version ?? "" })
      : t("newVersionTitle", { version: updateInfo?.version ?? "" })

  const primaryLabel =
    phase === "error"
      ? t("retry")
      : phase === "downloaded"
        ? canDownloadNative
          ? t("install")
          : t("restartNow")
        : phase === "installing"
          ? t("installing")
          : canDownloadNative
            ? t("apkDownload")
            : t("download")

  const primaryAction =
    phase === "error"
      ? retryFailedAction
      : phase === "downloaded"
        ? canDownloadNative
          ? handleInstall
          : handleRestart
        : handleDownload

  return (
    <Dialog
      open={canShowDialog}
      onOpenChange={(open) => {
        if (!open && !isBusy) {
          handleClose()
        } else if (open) {
          actions.setShowDialog(true)
        }
      }}
    >
      <DialogContent
        className="flex max-h-[85vh] flex-col overflow-hidden"
        showCloseButton={!isBusy}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{t("dialogDescription")}</DialogDescription>
        </DialogHeader>

        <div className="my-4 min-h-0 min-w-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-x-none">
          {phase === "downloading" ? (
            <div className="flex flex-col gap-2">
              <span className="text-sm text-muted-foreground">
                {t("downloading")} {progress}%
              </span>
              <Progress value={progress} />
            </div>
          ) : phase === "error" ? (
            <p className="text-sm text-destructive">{errorMsg}</p>
          ) : (
            <div className="max-w-full min-w-0 space-y-2 overflow-x-clip text-sm wrap-anywhere">
              {isHarmonyPackage && (
                <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                  {t("shellPackageNotice")}
                </p>
              )}
              {isShellFallback && (
                <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                  {t("shellUpdateNotice")}
                </p>
              )}
              {deliveryNotice && phase === "downloaded" && (
                <p className="text-xs text-destructive">{deliveryNotice}</p>
              )}
              {packageSaved && phase === "downloaded" && (
                <p className="text-xs text-muted-foreground">{t("packageSaved")}</p>
              )}
              {updateInfo?.body ? (
                <Suspense fallback={<p className="whitespace-pre-wrap">{updateInfo.body}</p>}>
                  <LazyMarkdown components={markdownComponents}>{updateInfo.body}</LazyMarkdown>
                </Suspense>
              ) : (
                <p className="text-sm text-muted-foreground">{t("noReleaseNotes")}</p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="flex-wrap">
          {isShellFallback ? (
            updateInfo?.releaseUrl ? (
              <>
                <Button variant="outline" onClick={handleClose}>
                  {t("skip")}
                </Button>
                <Button asChild>
                  <a
                    href={updateInfo.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleClose}
                  >
                    {t("viewRelease")}
                  </a>
                </Button>
              </>
            ) : (
              <Button onClick={handleClose}>{t("ok")}</Button>
            )
          ) : isHarmonyPackage &&
            (phase === "downloaded" || phase === "opening" || phase === "saving") ? (
            <>
              {!isBusy && (
                <Button variant="outline" onClick={handleClose}>
                  {packageSaved ? t("done") : t("skip")}
                </Button>
              )}
              {nativeActions.includes("save") && (
                <Button
                  variant={nativeActions.includes("open") ? "outline" : "default"}
                  onClick={() => void handleHarmonyDelivery("save")}
                  disabled={isBusy}
                >
                  {phase === "saving" ? t("savingPackage") : t("savePackage")}
                </Button>
              )}
              {nativeActions.includes("open") && (
                <Button onClick={() => void handleHarmonyDelivery("open")} disabled={isBusy}>
                  {phase === "opening" ? t("openingPackage") : t("openWithOtherApp")}
                </Button>
              )}
            </>
          ) : (
            <>
              {!isBusy && (
                <Button variant="outline" onClick={handleClose}>
                  {phase === "downloaded" ? t("cancel") : t("skip")}
                </Button>
              )}
              <Button onClick={() => void primaryAction()} disabled={isBusy}>
                {primaryLabel}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
