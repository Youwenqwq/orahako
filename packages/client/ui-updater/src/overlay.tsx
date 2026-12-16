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
import { HapActions } from "./hap-actions"
import type { UpdaterDictionary } from "./dictionary"
import type { UpdaterRuntimeStore } from "./store"

type DialogPhase = "idle" | "downloading" | "downloaded" | "installing" | "error"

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

  const isApk = updateInfo?.apkUpdateAvailable ?? false
  const isShellUpdate = !isApk && (updateInfo?.shellUpdateRequired ?? false)
  const isWebBundle = !isApk && !isShellUpdate && (updateInfo?.available ?? false)
  const [hapBusy, setHapBusy] = useState(false)
  const isBusy = hapBusy || phase === "downloading" || phase === "installing"
  const canShowDialog = showDialog && updateInfo !== null && (isApk || isShellUpdate || isWebBundle)

  const handleClose = useCallback(() => {
    actions.setShowDialog(false)
    setPhase("idle")
    setProgress(0)
    setErrorMsg("")
  }, [actions])

  const handleDownload = useCallback(async () => {
    if (!updateInfo) return
    setPhase("downloading")
    setProgress(0)
    try {
      if (isApk) {
        await updater.downloadApkInApp(updateInfo, setProgress)
      } else {
        await updater.downloadAndApply(updateInfo, setProgress)
      }
      setPhase("downloaded")
    } catch {
      setErrorMsg(t("errorDownload"))
      setPhase("error")
    }
  }, [isApk, t, updateInfo, updater])

  const handleRestart = useCallback(async () => {
    try {
      await updater.applyAndRestart()
    } catch {
      setErrorMsg(t("errorUnknown"))
      setPhase("error")
    }
  }, [t, updater])

  const handleInstallApk = useCallback(async () => {
    setPhase("installing")
    try {
      await updater.installDownloadedApk()
      handleClose()
    } catch {
      setErrorMsg(t("errorUnknown"))
      setPhase("error")
    }
  }, [handleClose, t, updater])

  const title =
    isApk || isShellUpdate
      ? t("apkNewVersionTitle", { version: updateInfo?.version ?? "" })
      : t("newVersionTitle", { version: updateInfo?.version ?? "" })

  const primaryLabel =
    phase === "downloaded"
      ? isApk
        ? t("install")
        : t("restartNow")
      : phase === "installing"
        ? t("installing")
        : isApk
          ? t("apkDownload")
          : t("download")

  const primaryAction =
    phase === "downloaded" ? (isApk ? handleInstallApk : handleRestart) : handleDownload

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
              {isShellUpdate && (
                <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                  {t("shellUpdateNotice")}
                </p>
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

        <DialogFooter>
          {isShellUpdate ? (
            updateInfo &&
            canShowDialog && (
              <HapActions
                key={updateInfo.version}
                t={t}
                updater={updater}
                request={{ mode: "update", info: updateInfo }}
                onBusyChange={setHapBusy}
                onClose={handleClose}
              />
            )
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
