import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleFadingArrowUp,
  Download,
  GitBranch,
  RotateCcw,
  Settings,
} from "lucide-react"
import { useCallback, useRef, useState } from "react"
import { toast } from "sonner"
import type { DerivedComponentProps, ObservableSource, SlotComponent } from "@orahako/sdk"
import type { PluginUpdateService, UpdateChannel, UpdateInfo } from "./contract"
import {
  blurActiveElement,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  GroupedListIcon,
  Input,
  ResponsiveModal,
  ResponsiveModalBody,
  ResponsiveModalContent,
  ResponsiveModalDescription,
  ResponsiveModalFooter,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
  Separator,
  Spinner,
  ToggleGroup,
  ToggleGroupItem,
  useHaptics,
  useLongPress,
} from "@orahako/ui-primitives"
import type { UpdaterDictionary } from "./dictionary"
import type { PwaInstallState } from "./pwa"
import type { UpdaterPreferencesStore } from "./store"

type CheckPhase = "idle" | "checking" | "up-to-date" | "error"

const ICON_INSET_DIVIDER_CLASS =
  "[&>*:not(:first-child)]:relative [&>*:not(:first-child)]:before:pointer-events-none [&>*:not(:first-child)]:before:absolute [&>*:not(:first-child)]:before:top-0 [&>*:not(:first-child)]:before:right-4 [&>*:not(:first-child)]:before:left-14 [&>*:not(:first-child)]:before:h-px [&>*:not(:first-child)]:before:bg-border/60"

const CHANNEL_OPTIONS: readonly {
  readonly value: UpdateChannel
  readonly labelKey: "channelStable" | "channelBeta" | "channelCanary"
  readonly descKey: "channelStableDesc" | "channelBetaDesc" | "channelCanaryDesc"
}[] = [
  { value: "stable", labelKey: "channelStable", descKey: "channelStableDesc" },
  { value: "beta", labelKey: "channelBeta", descKey: "channelBetaDesc" },
  { value: "canary", labelKey: "channelCanary", descKey: "channelCanaryDesc" },
]

const toMirrorToggleValue = (mirror: string): string => (mirror === "" ? "__direct__" : mirror)

export interface UpdaterAboutInject {
  readonly updater: PluginUpdateService
  readonly currentVersion: string
  readonly defaultChannel: UpdateChannel
  readonly isNative: () => boolean
  readonly onPresentUpdate: (info: UpdateInfo) => void
  readonly promptPwaInstall: () => Promise<unknown>
  readonly checkWebUpdate?: () => Promise<unknown>
  readonly pwaSupported?: boolean
  readonly hooks: {
    readonly installState: ObservableSource<PwaInstallState>
  }
}

export type UpdaterAboutSectionProps = DerivedComponentProps<
  Record<string, never>,
  UpdaterDictionary,
  undefined,
  UpdaterPreferencesStore,
  UpdaterAboutInject
>

export const UpdaterAboutSection: SlotComponent<UpdaterAboutSectionProps> = (props) => {
  const {
    t,
    useStore,
    actions,
    updater,
    defaultChannel,
    isNative,
    onPresentUpdate,
    promptPwaInstall,
    checkWebUpdate,
    pwaSupported,
    useInstallState,
  } = props

  const mirror = useStore((s) => s.mirror)
  const storedChannel = useStore((s) => s.channel)
  const channel = storedChannel ?? defaultChannel
  const installState = useInstallState()
  const performHaptic = useHaptics()
  const mirrors = updater.getMirrors()
  const native = isNative()

  const [checkPhase, setCheckPhase] = useState<CheckPhase>("idle")
  const [errorMsg, setErrorMsg] = useState("")
  const [showMirrorDialog, setShowMirrorDialog] = useState(false)
  const [showChannelModal, setShowChannelModal] = useState(false)
  const [dialogPreset, setDialogPreset] = useState("")
  const [dialogCustomValue, setDialogCustomValue] = useState("")
  const [showIosInstructions, setShowIosInstructions] = useState(false)
  const [promptingInstall, setPromptingInstall] = useState(false)
  const [showResetDialog, setShowResetDialog] = useState(false)
  const [resetting, setResetting] = useState(false)
  const requestIdRef = useRef(0)

  const openMirrorDialog = useCallback(() => {
    const isPreset = mirrors.some((m) => m.value === mirror)
    if (isPreset) {
      setDialogPreset(toMirrorToggleValue(mirror))
      setDialogCustomValue("")
    } else {
      setDialogPreset("__custom__")
      setDialogCustomValue(mirror)
    }
    setShowMirrorDialog(true)
  }, [mirror, mirrors])

  const longPressHandlers = useLongPress(openMirrorDialog)

  const openChannelModal = useCallback(() => {
    setShowChannelModal(true)
  }, [])

  const selectChannel = useCallback(
    (nextChannel: UpdateChannel) => {
      if (nextChannel !== channel) {
        requestIdRef.current += 1
        performHaptic("segmentTick")
        actions.setChannel(nextChannel)
        setCheckPhase("idle")
        setErrorMsg("")
      }
      setShowChannelModal(false)
    },
    [actions, channel, performHaptic]
  )

  const confirmMirror = useCallback(() => {
    const nextMirror =
      dialogPreset === "__custom__"
        ? dialogCustomValue.trim()
        : dialogPreset === "__direct__"
          ? ""
          : dialogPreset
    actions.setMirror(nextMirror)
    if (nextMirror !== mirror) {
      requestIdRef.current += 1
      setCheckPhase("idle")
      setErrorMsg("")
    }
    setShowMirrorDialog(false)
  }, [actions, dialogCustomValue, dialogPreset, mirror])

  const handleCheck = useCallback(async () => {
    if (!native) return
    const requestId = ++requestIdRef.current
    setCheckPhase("checking")
    try {
      const info = await updater.checkForUpdate({
        automatic: false,
        mirror,
        channel,
      })
      if (requestId !== requestIdRef.current) return
      if (info.available || info.shellUpdateRequired) {
        blurActiveElement()
        onPresentUpdate(info)
        setCheckPhase("idle")
      } else {
        setCheckPhase("up-to-date")
      }
    } catch (error) {
      if (requestId !== requestIdRef.current) return
      const message = error instanceof Error ? error.message : ""
      setErrorMsg(message === "RATE_LIMIT" ? t("errorRateLimit") : t("errorNetwork"))
      setCheckPhase("error")
    }
  }, [channel, mirror, native, onPresentUpdate, t, updater])

  const handleReset = useCallback(async () => {
    if (resetting) return
    setResetting(true)
    try {
      await updater.resetToBuiltin()
      setCheckPhase("idle")
      setShowResetDialog(false)
      toast.success(t("resetToFactorySuccess"))
    } catch {
      toast.error(t("resetToFactoryError"))
    } finally {
      setResetting(false)
    }
  }, [resetting, t, updater])

  const showInstallRow =
    !native &&
    !installState.installed &&
    (Boolean(installState.deferredPrompt) || installState.isIos)
  const showWebCheckRow = !native && Boolean(pwaSupported && checkWebUpdate)

  const handleInstallPwa = useCallback(async () => {
    if (!installState.deferredPrompt) {
      setShowIosInstructions(true)
      return
    }
    setPromptingInstall(true)
    try {
      await promptPwaInstall()
    } finally {
      setPromptingInstall(false)
    }
  }, [installState.deferredPrompt, promptPwaInstall])

  const channelLabel =
    channel === "beta"
      ? t("channelBeta")
      : channel === "canary"
        ? t("channelCanary")
        : t("channelStable")

  if (!native && !showInstallRow && !showWebCheckRow) return null

  return (
    <div data-updater-about="">
      <div className={cn("flex flex-col", ICON_INSET_DIVIDER_CLASS)}>
        {showInstallRow && (
          <button
            type="button"
            onClick={() => void handleInstallPwa()}
            disabled={promptingInstall}
            className="flex items-center gap-3 px-4 py-3 transition-colors active:bg-muted/60 disabled:opacity-50"
          >
            <GroupedListIcon>
              <Download className="size-4" />
            </GroupedListIcon>
            <span className="flex-1 text-left text-[15px] leading-snug font-normal text-foreground">
              {t("installApp")}
            </span>
            <span className="text-xs text-muted-foreground">{t("installAppDesc")}</span>
          </button>
        )}

        {showWebCheckRow && (
          <button
            type="button"
            data-pwa-check-update=""
            onClick={() => void checkWebUpdate?.()}
            className="flex items-center gap-3 px-4 py-3 transition-colors active:bg-muted/60"
          >
            <GroupedListIcon>
              <CircleFadingArrowUp className="size-4" />
            </GroupedListIcon>
            <span className="flex-1 text-left text-[15px] leading-snug font-normal text-foreground">
              {t("checkUpdate")}
            </span>
          </button>
        )}

        {native && (
          <>
            {checkPhase === "idle" && (
              <button
                type="button"
                onClick={() => void handleCheck()}
                {...longPressHandlers}
                className="flex items-center gap-3 px-4 py-3 transition-colors active:bg-muted/60"
              >
                <GroupedListIcon>
                  <CircleFadingArrowUp className="size-4" />
                </GroupedListIcon>
                <span className="flex-1 text-left text-[15px] leading-snug font-normal text-foreground">
                  {t("checkUpdate")}
                </span>
              </button>
            )}
            {checkPhase === "checking" && (
              <div className="flex items-center gap-3 px-4 py-3">
                <GroupedListIcon>
                  <Spinner className="size-4" />
                </GroupedListIcon>
                <span className="flex-1 text-left text-[15px] text-muted-foreground">
                  {t("checking")}
                </span>
              </div>
            )}
            {checkPhase === "up-to-date" && (
              <button
                type="button"
                onClick={() => void handleCheck()}
                {...longPressHandlers}
                className="flex items-center gap-3 px-4 py-3 transition-colors active:bg-muted/60"
              >
                <GroupedListIcon>
                  <CheckCircle2 className="size-4" />
                </GroupedListIcon>
                <span className="flex-1 text-left text-[15px] text-muted-foreground">
                  {t("upToDateDesc")}
                </span>
              </button>
            )}
            {checkPhase === "error" && (
              <div className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-center gap-3">
                  <GroupedListIcon className="bg-destructive/12 text-destructive">
                    <AlertCircle className="size-4" />
                  </GroupedListIcon>
                  <span className="flex-1 text-left text-sm text-destructive">{errorMsg}</span>
                </div>
                <div className="ml-11 flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => void handleCheck()}>
                    {t("retry")}
                  </Button>
                  <Button size="sm" variant="outline" onClick={openMirrorDialog}>
                    <Settings className="size-3.5" />
                    {t("mirrorSettings")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setShowResetDialog(true)}>
                    {t("resetToFactory")}
                  </Button>
                </div>
              </div>
            )}

            <button
              type="button"
              data-updater-channel=""
              onClick={openChannelModal}
              className="flex items-center gap-3 px-4 py-3 transition-colors active:bg-muted/60"
            >
              <GroupedListIcon>
                <GitBranch className="size-4" />
              </GroupedListIcon>
              <span className="flex-1 text-left text-[15px] leading-snug font-normal text-foreground">
                {t("channel")}
              </span>
              <span className="text-xs text-muted-foreground">{channelLabel}</span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground/70" />
            </button>
          </>
        )}
      </div>

      {showInstallRow && (
        <Dialog open={showIosInstructions} onOpenChange={setShowIosInstructions}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("installAppIosTitle")}</DialogTitle>
              <DialogDescription>{t("installAppDesc")}</DialogDescription>
            </DialogHeader>
            <ol className="ml-5 list-decimal space-y-2 text-sm">
              <li>{t("installAppIosStep1")}</li>
              <li>{t("installAppIosStep2")}</li>
              <li>{t("installAppIosStep3")}</li>
            </ol>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setShowIosInstructions(false)}>
                {t("ok")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {native && (
        <>
          <ResponsiveModal open={showChannelModal} onOpenChange={setShowChannelModal}>
            <ResponsiveModalContent className="sm:max-w-md">
              <ResponsiveModalHeader>
                <ResponsiveModalTitle>{t("channel")}</ResponsiveModalTitle>
                <ResponsiveModalDescription className="sr-only">
                  {t("channel")}
                </ResponsiveModalDescription>
              </ResponsiveModalHeader>
              <ResponsiveModalBody drawerClassName="pb-6">
                <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={t("channel")}>
                  {CHANNEL_OPTIONS.map((option) => {
                    const selected = channel === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => selectChannel(option.value)}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors",
                          selected
                            ? "bg-primary/10 text-primary dark:bg-primary/14"
                            : "bg-muted/45 text-foreground hover:bg-muted/70 active:bg-muted"
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium">{t(option.labelKey)}</div>
                          <div
                            className={cn(
                              "mt-0.5 text-xs",
                              selected ? "text-primary/80" : "text-muted-foreground"
                            )}
                          >
                            {t(option.descKey)}
                          </div>
                        </div>
                        {selected && <Check className="size-4 shrink-0 text-primary" />}
                      </button>
                    )
                  })}
                </div>
              </ResponsiveModalBody>
            </ResponsiveModalContent>
          </ResponsiveModal>

          <ResponsiveModal open={showMirrorDialog} onOpenChange={setShowMirrorDialog}>
            <ResponsiveModalContent className="sm:max-w-md">
              <ResponsiveModalHeader>
                <ResponsiveModalTitle>{t("mirrorSettings")}</ResponsiveModalTitle>
                <ResponsiveModalDescription>{t("mirrorSettingsDesc")}</ResponsiveModalDescription>
              </ResponsiveModalHeader>
              <ResponsiveModalBody>
                <div className="flex flex-col gap-3">
                  <ToggleGroup
                    type="single"
                    value={dialogPreset}
                    onValueChange={(v) => {
                      if (v) setDialogPreset(v)
                    }}
                    variant="outline"
                    size="sm"
                    className="flex flex-wrap"
                  >
                    {mirrors.map((m) => (
                      <ToggleGroupItem
                        key={m.value}
                        value={toMirrorToggleValue(m.value)}
                        className="text-xs"
                      >
                        {m.label}
                      </ToggleGroupItem>
                    ))}
                    <ToggleGroupItem value="__custom__" className="text-xs">
                      {t("mirrorCustom")}
                    </ToggleGroupItem>
                  </ToggleGroup>
                  {dialogPreset === "__custom__" && (
                    <Input
                      placeholder={t("mirrorPlaceholder")}
                      value={dialogCustomValue}
                      onChange={(e) => setDialogCustomValue(e.target.value)}
                      className="text-base md:text-xs"
                    />
                  )}
                  <Separator />
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">{t("resetToFactory")}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setShowMirrorDialog(false)
                        setShowResetDialog(true)
                      }}
                    >
                      <RotateCcw className="size-3.5" />
                      {t("resetToFactory")}
                    </Button>
                  </div>
                </div>
              </ResponsiveModalBody>
              <ResponsiveModalFooter>
                <Button variant="outline" onClick={() => setShowMirrorDialog(false)}>
                  {t("cancel")}
                </Button>
                <Button onClick={confirmMirror}>{t("confirm")}</Button>
              </ResponsiveModalFooter>
            </ResponsiveModalContent>
          </ResponsiveModal>
        </>
      )}

      <Dialog open={showResetDialog} onOpenChange={setShowResetDialog}>
        <DialogContent data-updater-reset-dialog="">
          <DialogHeader>
            <DialogTitle>{t("resetToFactory")}</DialogTitle>
            <DialogDescription>{t("resetToFactoryConfirmDesc")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={resetting}
              onClick={() => setShowResetDialog(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              data-updater-reset-confirm=""
              disabled={resetting}
              onClick={() => void handleReset()}
            >
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
