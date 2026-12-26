import { createElement } from "react"
import {
  definePlugin,
  PLUGIN_API_VERSION,
  resolveContributionText,
  type AppearanceColorMode,
  type AppearanceSnapshot,
  type HapticEffect,
  type ObservableSource,
  type PluginHostPreferenceSnapshot,
  type PluginLocale,
  type PluginManifest,
  type PluginPageContribution,
  type PluginUIServiceSnapshot,
  type PluginUpdatesSnapshot,
  type RouteLocation,
  type RouteTargetInput,
  type SlotName,
} from "@orahako/sdk"
import "./slots-declare"
import { AppearanceSettingsSection } from "./appearance-settings"
import { BackgroundMediaController, isRenderableBackgroundUrl } from "./background-media"
import { OrahakoBrandMark, type OrahakoBrandMarkProps } from "./brand-mark"
import { DefaultShell, defaultShellChildren, type ResolvedShellChrome } from "./default-shell"
import { shellDictionary } from "./dictionary"
import {
  buildDynamicColorCss,
  extractPaletteFromImageSource,
  extractPaletteFromRgba,
  formatDynamicSwatchColor,
  isDynamicColorSeed,
  normalizeHexColor,
  parseHexToDynamicColorSeed,
  srgbToOklch,
  type DynamicColorSeed,
} from "./dynamic-color"
import {
  buildMobileBottomTabs,
  buildSidebarGroups,
  isPagePrimary,
  resolveActivePageForLocation,
  resolveActiveScopedNavId,
  type AppNavContribution,
  type ShellMobileTab,
  type ShellSidebarGroup,
  type ShellSidebarItem,
} from "./nav-helpers"
import { PAGE_TRANSITION_STYLE, resolvePageOutletTransitionMode } from "./page-transition"
import { BackgroundPage } from "./pages/background-page"
import { DynamicColorPage } from "./pages/dynamic-color-page"
import { PullRefreshPage, type PullRefreshPageInject } from "./pages/pull-refresh-page"
import { buildThemePreviewDocument, ThemePage } from "./pages/theme-page"
import {
  appearanceStore,
  buildCardStyleCss,
  clampSidebarWidth,
  computeCardBgOpacity,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  type AppearanceStoreState,
  type BackgroundStyle,
  type CardStyle,
  type DynamicColorSource,
} from "./store"

export {
  appearanceStore,
  BackgroundMediaController,
  buildCardStyleCss,
  buildDynamicColorCss,
  buildMobileBottomTabs,
  buildSidebarGroups,
  buildThemePreviewDocument,
  clampSidebarWidth,
  computeCardBgOpacity,
  DEFAULT_SIDEBAR_WIDTH,
  extractPaletteFromImageSource,
  extractPaletteFromRgba,
  formatDynamicSwatchColor,
  isDynamicColorSeed,
  isPagePrimary,
  isRenderableBackgroundUrl,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  normalizeHexColor,
  OrahakoBrandMark,
  PAGE_TRANSITION_STYLE,
  parseHexToDynamicColorSeed,
  resolveActivePageForLocation,
  resolveActiveScopedNavId,
  resolvePageOutletTransitionMode,
  shellDictionary,
  srgbToOklch,
  ThemePage,
  type AppearanceStoreState,
  type AppNavContribution,
  type BackgroundStyle,
  type CardStyle,
  type DynamicColorSeed,
  type DynamicColorSource,
  type OrahakoBrandMarkProps,
  type ResolvedShellChrome,
  type ShellMobileTab,
  type ShellSidebarGroup,
  type ShellSidebarItem,
}

export const SHELL_PLUGIN_ID = "orahako.shell"
export const DEFAULT_SHELL_ID = "default"
const DEFAULT_SHELL_QUALIFIED_ID = `${SHELL_PLUGIN_ID}:${DEFAULT_SHELL_ID}`

const EMPTY_PREFERENCE_SNAPSHOT: PluginHostPreferenceSnapshot = {}

const STATIC_PREFERENCE_SOURCE: ObservableSource<PluginHostPreferenceSnapshot> = {
  getSnapshot: () => EMPTY_PREFERENCE_SNAPSHOT,
  subscribe: () => () => {},
}

export interface ShellPluginConfig {
  readonly appName?: string
  readonly appNameEn?: string
  readonly appIconUrl?: string
  readonly [key: string]: unknown
}

export const manifest: PluginManifest = {
  id: SHELL_PLUGIN_ID,
  name: "酸橙盒界面",
  version: "1.0.0",
  apiVersion: PLUGIN_API_VERSION,
  kind: "shell",
  entry: "index.js",
  required: true,
  blobQuotaMB: 32,
  inject: [
    "ui",
    "slots",
    "router",
    "navigation",
    "i18n",
    "storage",
    "native",
    "packageRuntime",
    "appearance",
  ],
}

const STATIC_PLUGIN_UPDATES_SNAPSHOT: PluginUpdatesSnapshot = {
  updates: [],
  count: 0,
  checking: false,
  lastCheckedAt: 0,
}

const STATIC_PLUGIN_UPDATES_SOURCE: ObservableSource<PluginUpdatesSnapshot> = {
  getSnapshot: () => STATIC_PLUGIN_UPDATES_SNAPSHOT,
  subscribe: () => () => {},
}

function SidebarUpdatesDot() {
  return createElement("span", {
    "aria-hidden": true,
    "data-sidebar-updates-dot": "",
    className:
      "pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-full bg-primary ring-2 ring-sidebar",
  })
}

export const uiShellPlugin = definePlugin<
  readonly [
    "ui",
    "slots",
    "router",
    "navigation",
    "i18n",
    "storage",
    "native",
    "packageRuntime",
    "appearance",
  ],
  ShellPluginConfig,
  readonly ["haptics", "http", "pluginUpdates"]
>({
  manifest,
  inject: [
    "ui",
    "slots",
    "router",
    "navigation",
    "i18n",
    "storage",
    "native",
    "packageRuntime",
    "appearance",
  ] as const,
  optionalInject: ["haptics", "http", "pluginUpdates"] as const,
  configSchema: {
    type: "object",
    properties: {
      appName: { type: "string" },
      appNameEn: { type: "string" },
      appIconUrl: { type: "string" },
    },
    additionalProperties: false,
  },
  apply(ctx, config: ShellPluginConfig = {}) {
    const appNameZh = config.appName ?? "酸橙盒"
    const appNameEn = config.appNameEn ?? "Orahako"

    const store = appearanceStore.create(ctx.storage)
    const media = new BackgroundMediaController({ blobs: ctx.storage.blobs })
    const pullRefreshMedia = new BackgroundMediaController({
      blobs: ctx.storage.blobs,
      fileKey: "pull-refresh-indicator",
    })

    const syncPullRefreshAppearance = (): void => {
      const snap = store.source.getSnapshot()
      const customSrc = pullRefreshMedia.urlSource.getSnapshot() ?? undefined
      ctx.appearance?.setPullRefreshIndicator?.({
        mode: snap.pullRefreshMode,
        ...(snap.pullRefreshMode === "custom" && customSrc ? { customSrc } : {}),
      })
    }

    let lastBackgroundImage = store.source.getSnapshot().backgroundImage
    let lastPullRefreshImage = store.source.getSnapshot().pullRefreshImage
    const unsubscribeStore = store.source.subscribe(() => {
      const snap = store.source.getSnapshot()
      if (snap.backgroundImage !== lastBackgroundImage) {
        lastBackgroundImage = snap.backgroundImage
        void media.syncToken(lastBackgroundImage)
      }
      if (snap.pullRefreshImage !== lastPullRefreshImage) {
        lastPullRefreshImage = snap.pullRefreshImage
        void pullRefreshMedia.syncToken(lastPullRefreshImage)
      }
      syncPullRefreshAppearance()
    })
    const unsubscribePullRefreshMedia = pullRefreshMedia.urlSource.subscribe(() => {
      syncPullRefreshAppearance()
    })
    void media.syncToken(lastBackgroundImage)
    void pullRefreshMedia.syncToken(lastPullRefreshImage)
    syncPullRefreshAppearance()

    const appearanceSource: ObservableSource<AppearanceSnapshot> = ctx.appearance.state

    const setColorMode = (colorMode: AppearanceColorMode): void => {
      ctx.appearance.setColorMode(colorMode)
    }

    const resolveStartupPage = (): string =>
      ctx.packageRuntime.preferenceState?.getSnapshot().startupPage ??
      ctx.packageRuntime.getStartupPage?.() ??
      ctx.packageRuntime.defaultLanding?.() ??
      ""

    ctx.effect(() => () => {
      unsubscribeStore()
      unsubscribePullRefreshMedia()
      media.dispose()
      pullRefreshMedia.dispose()
      store.dispose()
    })

    const getAppName = (locale: PluginLocale): string => (locale === "en" ? appNameEn : appNameZh)

    const groupLabelFor = (group: string): string => {
      const translateLocal = ctx.i18n.translator(shellDictionary)
      switch (group) {
        case "main":
          return translateLocal("shell.groupMain")
        case "academic":
          return translateLocal("shell.groupAcademic")
        case "platform":
          return translateLocal("shell.groupPlatform")
        case "fees":
          return translateLocal("shell.groupFees")
        case "life":
          return translateLocal("shell.groupLife")
        case "tools":
          return translateLocal("shell.groupTools")
        case "fun":
          return translateLocal("shell.groupFun")
        case "extras":
          return translateLocal("shell.groupExtras")
        case "plugins":
          return translateLocal("shell.groupPlugins")
        case "account":
          return translateLocal("shell.groupAccount")
        default:
          return group
      }
    }

    const resolveChrome = (
      location: RouteLocation,
      uiSnapshot: PluginUIServiceSnapshot,
      locale: PluginLocale
    ): ResolvedShellChrome => {
      const activePage = resolveActivePageForLocation(
        location,
        uiSnapshot.pages,
        ctx.navigation,
        resolveStartupPage()
      )

      const pageTitle = activePage
        ? resolveContributionText({
            dictionary: activePage.dictionary,
            key: activePage.titleKey,
            literal: activePage.title ?? activePage.id,
            locale,
            pluginId: activePage.pluginId,
            i18n: ctx.i18n,
          })
        : getAppName(locale)

      const showBack = activePage
        ? !activePage.root && !isPagePrimary(activePage, uiSnapshot.navigation)
        : false
      const fullscreen = Boolean(activePage?.fullscreen || activePage?.immersive)
      const routeKey = activePage
        ? `${location.pathname}?${activePage.pluginId}:${activePage.id}`
        : location.href

      const appNav = ctx.navigation.forScope<AppNavContribution>("app")
      const hasPluginUpdates = (ctx.pluginUpdates?.getSnapshot().count ?? 0) > 0
      const resolvedAppNav = hasPluginUpdates
        ? appNav.map((item) =>
            !item.badge && item.pluginId === "orahako.plugin-manager" && item.page === "plugins"
              ? { ...item, badge: SidebarUpdatesDot }
              : item
          )
        : appNav
      const { mainGroups, accountItems } = buildSidebarGroups({
        appNav: resolvedAppNav,
        navigationGroups: uiSnapshot.navigationGroups,
        pages: uiSnapshot.pages,
        activePage,
        locale,
        groupLabel: groupLabelFor,
        i18n: ctx.i18n,
        formatHref: (rawHref) => ctx.router.href(rawHref),
        pushTarget: (pluginId, pageId, params) => {
          ctx.router.push({
            pluginId,
            pageId,
            ...(params !== undefined ? { params } : {}),
          })
        },
      })

      const { scope: mobileTabScope, tabs: mobileTabs } = buildMobileBottomTabs({
        navigation: ctx.navigation,
        pages: uiSnapshot.pages,
        activePage,
        locationParams: location.params,
        locale,
        i18n: ctx.i18n,
        formatHref: (rawHref) => ctx.router.href(rawHref),
        replaceTarget: (pluginId, pageId, params) => {
          ctx.router.replace({
            pluginId,
            pageId,
            ...(params !== undefined ? { params } : {}),
          })
        },
      })
      const pluginTabs = mobileTabScope === "plugin" ? mobileTabs : []

      const isDesktopSidebarEntry = Boolean(
        activePage &&
        appNav.some(
          (item) =>
            item.sidebar !== false &&
            item.pluginId === activePage.pluginId &&
            item.page === activePage.id
        )
      )
      const isVisiblePluginTab =
        !fullscreen && pluginTabs.length > 1 && pluginTabs.some((tab) => tab.isActive)
      const showDesktopBack = showBack && !isDesktopSidebarEntry && !isVisiblePluginTab

      return {
        activePage,
        pageTitle,
        showBack,
        showDesktopBack,
        fullscreen,
        routeKey,
        mainGroups,
        accountItems,
        mobileTabs,
        pluginTabs,
      }
    }

    const resolveBackFallback = (): RouteTargetInput | undefined => {
      const location = ctx.router.current.getSnapshot()
      const snapshot = ctx.ui.getSnapshot()
      const activePage = resolveActivePageForLocation(
        location,
        snapshot.pages,
        ctx.navigation,
        resolveStartupPage()
      )
      if (!activePage || activePage.root || isPagePrimary(activePage, snapshot.navigation)) {
        return undefined
      }

      if (activePage.parent) {
        const parentInSamePlugin = snapshot.pages.find(
          (candidate) =>
            candidate.pluginId === activePage.pluginId && candidate.id === activePage.parent
        )
        if (parentInSamePlugin) {
          return { pluginId: parentInSamePlugin.pluginId, pageId: parentInSamePlugin.id }
        }
        const parentTarget = ctx.navigation.resolve(activePage.parent)
        if (parentTarget) {
          return { pluginId: parentTarget.pluginId, pageId: parentTarget.pageId }
        }
      }

      const primaryTarget = ctx.navigation.primary()
      if (
        primaryTarget &&
        (primaryTarget.pluginId !== activePage.pluginId || primaryTarget.pageId !== activePage.id)
      ) {
        return { pluginId: primaryTarget.pluginId, pageId: primaryTarget.pageId }
      }
      return undefined
    }
    ctx.router.registerBackFallback(resolveBackFallback)

    const handleBack = (_activePage: PluginPageContribution | undefined): void => {
      ctx.router.back()
    }

    const registerBackHandler = (onBack: () => void, priority: number): (() => void) =>
      ctx.router.registerBackGuard(() => {
        onBack()
        return false
      }, priority)

    for (const [name, spec] of Object.entries(defaultShellChildren)) {
      ctx.slots.declare({ name: name as SlotName, kind: spec.kind })
    }

    ctx.ui.registerShell(
      {
        id: DEFAULT_SHELL_ID,
        name: appNameZh,
        supportsThemes: true,
        dictionary: shellDictionary,
        children: defaultShellChildren,
        declareChildren: false,
        store,
        inject: () => ({
          hooks: {
            location: ctx.router.current,
            ui: ctx.ui.state,
            navRevision: ctx.navigation.state,
            backgroundUrl: media.urlSource,
            preference: ctx.packageRuntime.preferenceState ?? STATIC_PREFERENCE_SOURCE,
            appearance: appearanceSource,
            pluginUpdates: ctx.pluginUpdates?.state ?? STATIC_PLUGIN_UPDATES_SOURCE,
          },
          ...(ctx.native.platform === "harmony" &&
          ctx.native.capabilities.has("native.immersive-material@1")
            ? { supportsNativeChrome: true }
            : {}),
          setColorMode,
          syncThemeColor: () => ctx.appearance?.syncThemeColor?.(),
          performHaptic: (effect: HapticEffect) => ctx.haptics?.perform(effect),
          ...(ctx.native.isNative
            ? {
                saveImage: async (blob: Blob, fileName?: string) => {
                  await ctx.native.saveImage(blob, fileName)
                  return { status: "saved" as const }
                },
              }
            : {}),
          ...(ctx.http
            ? {
                fetchImage: async (url: string) => {
                  const res = await ctx.http!.send({
                    method: "GET",
                    url,
                    redirect: "follow",
                    responseType: "arraybuffer",
                  })
                  if (res.status < 200 || res.status >= 300) {
                    throw new Error(`HTTP ${res.status}`)
                  }
                  const buffer = await res.arrayBuffer()
                  const rawType = res.headers["content-type"]
                  const contentType = Array.isArray(rawType) ? rawType[0] : rawType
                  return new Blob([buffer], {
                    type: contentType?.split(";")[0]?.trim() || "image/jpeg",
                  })
                },
              }
            : {}),
          getAppName,
          appIconUrl: config.appIconUrl,
          getStartupPreference: () =>
            ctx.packageRuntime.preferenceState?.getSnapshot().startupPage ??
            ctx.packageRuntime.getStartupPage?.() ??
            "",
          resolveChrome,
          settingsHref: ctx.router.href({ route: "settings" }),
          navigateToSettings: () => {
            ctx.router.push({ route: "settings" })
          },
          handleBack,
          registerBackHandler,
        }),
      },
      DefaultShell
    )

    ctx.ui.registerPage(
      {
        id: "theme",
        route: "theme",
        title: "界面主题",
        titleKey: "theme.title",
        requiresProvider: false,
        parent: "settings",
        dictionary: shellDictionary,
        inject: () => ({
          hooks: {
            ui: ctx.ui.state,
            preference: ctx.packageRuntime.preferenceState ?? STATIC_PREFERENCE_SOURCE,
          },
          getActiveTheme: () => ctx.packageRuntime.getActiveTheme?.() ?? "",
          setActiveTheme: (themeId: string | undefined) =>
            ctx.packageRuntime.setActiveTheme?.(themeId),
        }),
      },
      ThemePage
    )

    ctx.ui.registerPage(
      {
        id: "dynamic-color",
        route: "dynamic-color",
        title: "动态配色",
        titleKey: "dynamicColor.title",
        requiresProvider: false,
        parent: "settings",
        dictionary: shellDictionary,
        store,
        inject: () => ({
          hooks: {
            backgroundUrl: media.urlSource,
          },
        }),
      },
      DynamicColorPage
    )

    ctx.ui.registerPage(
      {
        id: "background",
        route: "background",
        title: "背景设置",
        titleKey: "background.title",
        requiresProvider: false,
        parent: "settings",
        dictionary: shellDictionary,
        store,
        inject: () => ({
          hooks: {
            backgroundUrl: media.urlSource,
          },
          saveBackgroundDataUrl: (dataUrl: string) => media.saveDataUrl(dataUrl),
          removeBackground: () => media.remove(),
        }),
      },
      BackgroundPage
    )

    ctx.ui.registerPage(
      {
        id: "pull-refresh",
        route: "pull-refresh",
        title: "下拉刷新动画",
        titleKey: "appearance.pullRefresh",
        requiresProvider: false,
        parent: "settings",
        dictionary: shellDictionary,
        store,
        inject: (): PullRefreshPageInject => ({
          hooks: {
            pullRefreshUrl: pullRefreshMedia.urlSource,
          },
          savePullRefreshDataUrl: (dataUrl: string) => pullRefreshMedia.saveDataUrl(dataUrl),
          removePullRefreshImage: () => pullRefreshMedia.remove(),
        }),
      },
      PullRefreshPage
    )

    ctx.slots.inject("settings.appearance", () =>
      ctx.slots.register(
        {
          id: "shell-appearance-controls",
          slot: "settings.appearance",
          order: 10,
          dictionary: shellDictionary,
          store,
          inject: () => ({
            hooks: {
              ui: ctx.ui.state,
              preference: ctx.packageRuntime.preferenceState ?? STATIC_PREFERENCE_SOURCE,
              appearance: appearanceSource,
            },
            setColorMode,
            getActiveShell: () => ctx.packageRuntime.getActiveShell?.(),
            getDefaultShell: () => ctx.packageRuntime.defaultShell?.(),
            setActiveShell: (shellId: string | undefined) =>
              ctx.packageRuntime.setActiveShell?.(shellId),
            defaultShellQualifiedId: DEFAULT_SHELL_QUALIFIED_ID,
            getActiveTheme: () => ctx.packageRuntime.getActiveTheme?.() ?? "",
            themeHref: ctx.router.href({ route: "theme" }),
            navigateToTheme: () => {
              ctx.router.push({ route: "theme" })
            },
            dynamicColorHref: ctx.router.href({ route: "dynamic-color" }),
            navigateToDynamicColor: () => {
              ctx.router.push({ route: "dynamic-color" })
            },
            backgroundHref: ctx.router.href({ route: "background" }),
            navigateToBackground: () => {
              ctx.router.push({ route: "background" })
            },
            pullRefreshHref: ctx.router.href({ route: "pull-refresh" }),
            navigateToPullRefresh: () => {
              ctx.router.push({ route: "pull-refresh" })
            },
          }),
        },
        AppearanceSettingsSection
      )
    )
  },
})

export const shellPlugin = uiShellPlugin
export default uiShellPlugin
