import { createElement } from "react"
import { toast } from "sonner"
import { definePlugin, PLUGIN_API_VERSION } from "@orahako/sdk"
import { Progress } from "@orahako/ui-primitives"
import type { UpdateInfo, UpdateMirror } from "./contract"
import { UpdaterAboutSection, type UpdaterAboutSectionProps } from "./controls"
import { updaterDictionary, type UpdaterDictionary } from "./dictionary"
import { HarmonyDebugPanel, HarmonyInstallerSetting } from "./hap-actions"
import { UpdaterOverlay, type UpdaterOverlayProps } from "./overlay"
import {
  createPwaController,
  parsePwaBuildVersion,
  PWA_UPDATE_CHECK_INTERVAL_MS,
  type BeforeInstallPromptEvent,
  type PwaController,
  type PwaControllerOptions,
  type PwaInstallState,
  type PwaUpdateStatus,
} from "./pwa"
import {
  ConfiguredUpdateService,
  DEFAULT_MIRRORS,
  EMPTY_UPDATE,
  getVersionChannel,
  isNewer,
  type ConfiguredUpdateOptions,
} from "./service"
import {
  isUpdateChannel,
  updaterPreferencesStore,
  updaterRuntimeStore,
  type UpdaterPreferencesState,
  type UpdaterPreferencesStore,
  type UpdaterRuntimeState,
  type UpdaterRuntimeStore,
} from "./store"

declare module "@orahako/sdk" {
  interface SlotMap {
    "onboarding.permissions": { kind: "list"; owner: Record<string, never> }
    "settings.general": { kind: "list"; owner: Record<string, never> }
    "debug.panels": { kind: "list"; owner: Record<string, never> }
    "shell.overlay": { kind: "list"; owner: Record<string, never> }
    "about.extra": { kind: "list"; owner: Record<string, never> }
  }
}

export {
  ConfiguredUpdateService,
  createPwaController,
  DEFAULT_MIRRORS,
  EMPTY_UPDATE,
  getVersionChannel,
  isNewer,
  isUpdateChannel,
  parsePwaBuildVersion,
  PWA_UPDATE_CHECK_INTERVAL_MS,
  UpdaterAboutSection,
  updaterDictionary,
  UpdaterOverlay,
  updaterPreferencesStore,
  updaterRuntimeStore,
  type BeforeInstallPromptEvent,
  type ConfiguredUpdateOptions,
  type PwaController,
  type PwaControllerOptions,
  type PwaInstallState,
  type PwaUpdateStatus,
  type UpdaterAboutSectionProps,
  type UpdaterDictionary,
  type UpdaterOverlayProps,
  type UpdaterPreferencesState,
  type UpdaterPreferencesStore,
  type UpdaterRuntimeState,
  type UpdaterRuntimeStore,
}

export type {
  HapRequest,
  HapAction,
  HapResult,
  HarmonyInstallerInfo,
  PluginUpdateService,
  UpdateApkVariant,
  UpdateChannel,
  UpdateCheckOptions,
  UpdateInfo,
  UpdateManifest,
  UpdateManifestEntry,
  UpdateMirror,
} from "./contract"

export type UpdaterPluginConfig = {
  readonly manifestUrl?: string
  readonly currentVersion: string
  readonly mirrors?: readonly UpdateMirror[]
  readonly mirrorableOrigins?: readonly string[]
  readonly basePath?: string
  readonly enableServiceWorker?: boolean
  readonly releaseTagUrlTemplate?: string
}

const PWA_UPDATE_TOAST_ID = "orahako-pwa-update"

function resolveReleaseTagUrl(template: string | undefined, version: string): string | null {
  const trimmed = template?.trim()
  if (!trimmed || !version.trim()) return null
  return trimmed.replaceAll("{version}", encodeURIComponent(version.trim()))
}

export const updaterPlugin = definePlugin<
  readonly ["slots", "i18n", "storage", "native"],
  UpdaterPluginConfig,
  readonly ["packageRuntime"]
>({
  manifest: {
    id: "orahako.updater",
    name: "应用更新",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "runtime",
    provides: ["updater"],
    providerIndependent: true,
    entry: "index.js",
    inject: ["slots", "i18n", "storage", "native"],
    description: "原生壳/OTA 更新、Web PWA Service Worker 更新与连接镜像控制",
  },
  inject: ["slots", "i18n", "storage", "native"] as const,
  optionalInject: ["packageRuntime"] as const,
  configSchema: {
    type: "object",
    required: ["currentVersion"],
    properties: {
      manifestUrl: { type: "string", minLength: 1 },
      currentVersion: { type: "string", minLength: 1 },
      mirrors: {
        type: "array",
        items: {
          type: "object",
          required: ["label", "value"],
          properties: {
            label: { type: "string", minLength: 1 },
            value: { type: "string" },
          },
          additionalProperties: false,
        },
      },
      mirrorableOrigins: {
        type: "array",
        items: { type: "string", minLength: 1 },
      },
      basePath: { type: "string" },
      enableServiceWorker: { type: "boolean" },
      releaseTagUrlTemplate: { type: "string", minLength: 1 },
    },
    additionalProperties: false,
  },
  apply(ctx, config: UpdaterPluginConfig) {
    const defaultChannel = getVersionChannel(config.currentVersion)
    const preferencesStore = updaterPreferencesStore.create(ctx.storage)
    const runtimeStore = updaterRuntimeStore.create()
    const translator = ctx.i18n.translator(updaterDictionary)

    ctx.i18n.register({
      zh: { update: updaterDictionary.zh },
      en: { update: updaterDictionary.en },
    })

    const service = new ConfiguredUpdateService({
      ...(config.manifestUrl !== undefined ? { manifestUrl: config.manifestUrl } : {}),
      currentVersion: config.currentVersion,
      ...(config.mirrors !== undefined ? { mirrors: config.mirrors } : {}),
      ...(config.mirrorableOrigins !== undefined
        ? { mirrorableOrigins: config.mirrorableOrigins }
        : {}),
      storage: ctx.storage.local,
      native: ctx.native,
    })
    ctx.set("updater", service)

    let pwaToastVisible = false

    const pwa = createPwaController({
      storage: ctx.storage.local,
      isNative: () => ctx.native.isNative,
      currentVersion: config.currentVersion,
      ...(config.basePath !== undefined ? { basePath: config.basePath } : {}),
      ...(config.enableServiceWorker !== undefined
        ? { enableServiceWorker: config.enableServiceWorker }
        : {}),
      onOfflineReady: () => toast.success(translator("offlineReady")),
      onUpdated: (version) => {
        const releaseUrl = resolveReleaseTagUrl(config.releaseTagUrlTemplate, version)
        toast.success(translator("pwaUpdatedTitle", { version }), {
          description: translator("pwaUpdatedDesc"),
          duration: 8000,
          ...(releaseUrl
            ? {
                action: {
                  label: translator("viewReleaseNotes"),
                  onClick: () => {
                    if (typeof window !== "undefined") {
                      window.open(releaseUrl, "_blank", "noopener,noreferrer")
                    }
                  },
                },
              }
            : {}),
        })
      },
    })

    const syncPwaUpdateToast = (status: PwaUpdateStatus): void => {
      if (status.phase === "idle") {
        if (pwaToastVisible) {
          pwaToastVisible = false
          toast.dismiss(PWA_UPDATE_TOAST_ID)
        }
        return
      }
      if (status.phase === "checking") {
        pwaToastVisible = true
        toast.loading(translator("checking"), {
          id: PWA_UPDATE_TOAST_ID,
          description: undefined,
          action: undefined,
          cancel: undefined,
          duration: Infinity,
        })
        return
      }
      if (status.phase === "downloading") {
        pwaToastVisible = true
        const message =
          status.version && status.progress !== null
            ? translator("pwaDownloadingVersionProgress", {
                version: status.version,
                percent: status.progress,
              })
            : status.version
              ? translator("pwaDownloadingVersion", { version: status.version })
              : status.progress !== null
                ? translator("pwaDownloadingProgress", { percent: status.progress })
                : translator("pwaDownloading")
        toast.loading(message, {
          id: PWA_UPDATE_TOAST_ID,
          duration: Infinity,
          action: undefined,
          cancel: undefined,
          classNames: { content: "min-w-0 flex-1", title: "tabular-nums" },
          description:
            status.progress !== null
              ? createElement(Progress, {
                  value: status.progress,
                  className: "mt-1.5 h-1.5 w-full",
                })
              : undefined,
        })
        return
      }
      if (status.phase === "ready") {
        pwaToastVisible = true
        const description = status.version
          ? translator("pwaReadyVersion", { version: status.version })
          : translator("pwaReady")
        toast.info(translator("pwaReadyTitle"), {
          id: PWA_UPDATE_TOAST_ID,
          description,
          duration: Infinity,
          action: {
            label: translator("pwaRestart"),
            onClick: () => {
              toast.loading(translator("applying"), {
                id: PWA_UPDATE_TOAST_ID,
                description: undefined,
                action: undefined,
                cancel: undefined,
                duration: Infinity,
              })
              void pwa.applyWebUpdate()
            },
          },
          cancel: {
            label: translator("pwaLater"),
            onClick: () => {
              void pwa.dismissWebUpdate()
            },
          },
        })
        return
      }
      if (status.phase === "up-to-date") {
        pwaToastVisible = true
        toast.success(translator("upToDate"), {
          id: PWA_UPDATE_TOAST_ID,
          description: undefined,
          action: undefined,
          cancel: undefined,
          duration: 3000,
        })
        return
      }
      if (status.phase === "error") {
        pwaToastVisible = true
        toast.error(translator("pwaUpdateError"), {
          id: PWA_UPDATE_TOAST_ID,
          description: undefined,
          action: undefined,
          cancel: undefined,
          duration: 5000,
        })
      }
    }

    const unsubPwaStatus = pwa.updateStatus.subscribe(() => {
      if (disposed) return
      syncPwaUpdateToast(pwa.updateStatus.getSnapshot())
    })
    pwa.start()

    let disposed = false
    ctx.effect(() => () => {
      disposed = true
      unsubPwaStatus()
      if (pwaToastVisible) {
        pwaToastVisible = false
        toast.dismiss(PWA_UPDATE_TOAST_ID)
      }
      pwa.dispose()
      service.dispose()
      preferencesStore.dispose()
      runtimeStore.dispose()
    })

    // Confirm startup with native.ota@1 immediately so newly applied OTA bundles commit before appReadyTimeoutMs.
    if (ctx.native.isNative) {
      service.notifyAppReady().catch(() => {})
    }

    const onPreferencesHydrated = () => {
      if (disposed || !preferencesStore.hydrated.getSnapshot()) return false
      if (preferencesStore.source.getSnapshot().channel === null) {
        preferencesStore.actions.setChannel(defaultChannel)
      }
      if (
        ctx.native.isNative &&
        config.manifestUrl &&
        ctx.packageRuntime?.getUpdatesEnabled?.() !== false
      ) {
        const prefs = preferencesStore.source.getSnapshot()
        void service
          .checkForUpdate({
            automatic: true,
            mirror: prefs.mirror,
            channel: prefs.channel ?? defaultChannel,
          })
          .then((info) => {
            if (disposed) return
            if (info.available || info.apkUpdateAvailable || info.shellUpdateRequired) {
              runtimeStore.actions.presentUpdate(info)
            }
          })
          .catch(() => {})
      }
      return true
    }

    if (!onPreferencesHydrated()) {
      const unsubHydrated = preferencesStore.hydrated.subscribe(() => {
        if (onPreferencesHydrated()) {
          unsubHydrated()
        }
      })
      ctx.effect(() => unsubHydrated)
    }

    if (ctx.native.isNative && ctx.native.platform === "harmony") {
      for (const slot of ["settings.general", "onboarding.permissions"] as const) {
        ctx.slots.inject(slot, () =>
          ctx.slots.register(
            {
              id: `updater-installer-${slot}`,
              slot,
              order: 10,
              dictionary: updaterDictionary,
              inject: () => ({ updater: service }),
            },
            HarmonyInstallerSetting
          )
        )
      }
      ctx.slots.inject("debug.panels", () =>
        ctx.slots.register(
          {
            id: "updater-harmony-installer",
            slot: "debug.panels",
            order: 10,
            dictionary: updaterDictionary,
            inject: () => ({ updater: service }),
          },
          HarmonyDebugPanel
        )
      )
    }

    ctx.slots.inject("shell.overlay", () =>
      ctx.slots.register(
        {
          id: "updater-overlay",
          slot: "shell.overlay",
          order: 30,
          dictionary: updaterDictionary,
          store: runtimeStore,
          inject: () => ({
            updater: service,
          }),
        },
        UpdaterOverlay
      )
    )

    ctx.slots.inject("about.extra", () =>
      ctx.slots.register(
        {
          id: "updater-about",
          slot: "about.extra",
          order: 20,
          dictionary: updaterDictionary,
          store: preferencesStore,
          inject: () => ({
            updater: service,
            currentVersion: config.currentVersion,
            defaultChannel,
            isNative: () => ctx.native.isNative,
            onPresentUpdate: (info: UpdateInfo) => runtimeStore.actions.presentUpdate(info),
            promptPwaInstall: () => pwa.promptInstall(),
            checkWebUpdate: () => pwa.prepareWebUpdate({ force: true }),
            pwaSupported: pwa.isSupported(),
            hooks: {
              installState: pwa.installState,
            },
          }),
        },
        UpdaterAboutSection
      )
    )
  },
})

export default updaterPlugin
