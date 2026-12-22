import { Compass, LayoutGrid, Puzzle } from "lucide-react"
import {
  definePlugin,
  getHostPlatform,
  type MarketplaceIndex,
  type ObservableSource,
  type PluginEnvironmentSnapshot,
  type PluginHostPreferenceSnapshot,
} from "@orahako/sdk"
import {
  DEFAULT_CATEGORIES,
  groupByPluginCategory,
  pluginCategory,
  resolveCategoryIconName,
  resolveCategoryLabel,
  resolvePluginCategories,
  type PluginCategory,
  type PluginCategoryInput,
} from "./categories"
import {
  createPluginManagerController,
  type PluginManagerActivitySnapshot,
  type PluginManagerController,
  type PluginManagerTab,
} from "./controller"
import { pluginsDictionary, type PluginsDictionary } from "./dictionary"
import { pluginManagerManifest, pluginManagerNavSpec } from "./meta"
import {
  PluginDetailPage,
  type PluginDetailPageInject,
  type PluginDetailPageProps,
} from "./detail-page"
import {
  PluginsHeaderActions,
  type PluginsHeaderActionsInject,
  type PluginsHeaderActionsProps,
} from "./header-actions"
import { PluginsPage, type PluginsPageInject, type PluginsPageProps } from "./page"
import { clearReadmeCache } from "./readme"
import { UpdatesDot } from "./shared"
import "./slots-declare"
import { PLUGIN_DETAIL_PAGE_CHILDREN, PLUGIN_MANAGER_PAGE_CHILDREN } from "./slots-declare"
import {
  pluginManagerPreferencesStore,
  type PluginManagerPreferencesState,
  type PluginManagerPreferencesStore,
  type PluginManagerPreferencesStoreInstance,
} from "./store"

export {
  DEFAULT_CATEGORIES,
  createPluginManagerController,
  groupByPluginCategory,
  pluginCategory,
  resolveCategoryIconName,
  resolveCategoryLabel,
  resolvePluginCategories,
  pluginManagerPreferencesStore,
  pluginsDictionary,
  PluginDetailPage,
  PluginsHeaderActions,
  PluginsPage,
  type PluginCategory,
  type PluginCategoryInput,
  type PluginDetailPageInject,
  type PluginDetailPageProps,
  type PluginEnvironmentSnapshot,
  type PluginManagerActivitySnapshot,
  type PluginManagerController,
  type PluginManagerTab,
  type PluginManagerPreferencesState,
  type PluginManagerPreferencesStore,
  type PluginManagerPreferencesStoreInstance,
  type PluginsDictionary,
  type PluginsHeaderActionsInject,
  type PluginsHeaderActionsProps,
  type PluginsPageInject,
  type PluginsPageProps,
}

const EMPTY_LOAD_ERRORS: ReadonlyMap<string, string> = new Map()

const EMPTY_PREFERENCE_SNAPSHOT: PluginHostPreferenceSnapshot = {
  marketEnabled: false,
  customMarketUrl: "",
}

const STATIC_PREFERENCE_SOURCE: ObservableSource<PluginHostPreferenceSnapshot> = {
  getSnapshot: () => EMPTY_PREFERENCE_SNAPSHOT,
  subscribe: () => () => {},
}

const STATIC_INSTALLING_SOURCE: ObservableSource<readonly string[]> = {
  getSnapshot: () => [],
  subscribe: () => () => {},
}

const STATIC_ENVIRONMENT_SNAPSHOT: PluginEnvironmentSnapshot = {
  scopeId: null,
}

const STATIC_ENVIRONMENT_SOURCE: ObservableSource<PluginEnvironmentSnapshot> = {
  getSnapshot: () => STATIC_ENVIRONMENT_SNAPSHOT,
  subscribe: () => () => {},
}

export const pluginManagerPlugin = definePlugin({
  manifest: pluginManagerManifest,
  inject: ["ui", "slots", "router", "i18n", "storage", "pluginManager", "packageRuntime"] as const,
  optionalInject: ["pluginUpdates", "navigation"] as const,
  apply(ctx) {
    const preferencesStore = pluginManagerPreferencesStore.create(ctx.storage)
    ctx.effect(() => () => preferencesStore.dispose())

    const environmentSource = ctx.pluginManager.environment ?? STATIC_ENVIRONMENT_SOURCE

    ctx.i18n.register({
      zh: { ...pluginsDictionary.zh, plugins: pluginsDictionary.zh },
      en: { ...pluginsDictionary.en, plugins: pluginsDictionary.en },
    })

    const preferenceSource: ObservableSource<PluginHostPreferenceSnapshot> =
      ctx.packageRuntime.preferenceState ?? STATIC_PREFERENCE_SOURCE
    const installingSource = ctx.packageRuntime.installing ?? STATIC_INSTALLING_SOURCE
    const listInstalled = () =>
      ctx.packageRuntime.listInstalled ? ctx.packageRuntime.listInstalled() : Promise.resolve([])
    const controller = createPluginManagerController({
      listInstalled,
      installing: installingSource,
    })
    ctx.effect(() => () => controller.dispose())

    let scopedNavCleanups: Array<() => void> = []
    let registeredMarketActive = false
    let currentHasUpdates = (ctx.pluginUpdates?.getSnapshot().count ?? 0) > 0

    const clearScopedNav = (): void => {
      for (const dispose of scopedNavCleanups) dispose()
      scopedNavCleanups = []
    }

    const syncScopedNav = (): void => {
      const pref = preferenceSource.getSnapshot()
      const hasMarketUrl = Boolean(
        (pref.marketEnabled ?? false) &&
        ((pref.customMarketUrl ?? "").trim() || ctx.packageRuntime.marketUrl?.())
      )
      if (hasMarketUrl === registeredMarketActive && scopedNavCleanups.length > 0) {
        return
      }
      if (!hasMarketUrl && !registeredMarketActive) return

      clearScopedNav()
      registeredMarketActive = hasMarketUrl
      if (!hasMarketUrl) return

      scopedNavCleanups = [
        ctx.ui.registerNavigation({
          id: "plugins-discover",
          scope: "plugin",
          title: "发现",
          titleKey: "tabDiscover",
          page: "plugins",
          icon: Compass,
          order: 1,
        }),
        ctx.ui.registerNavigation({
          id: "plugins-categories",
          scope: "plugin",
          title: "分类",
          titleKey: "tabCategories",
          page: "plugins",
          params: { tab: "categories" },
          icon: LayoutGrid,
          order: 2,
        }),
        ctx.ui.registerNavigation({
          id: "plugins-installed",
          scope: "plugin",
          title: "已安装",
          titleKey: "tabInstalled",
          page: "plugins",
          params: { tab: "installed" },
          icon: Puzzle,
          ...(currentHasUpdates ? { badge: UpdatesDot } : {}),
          order: 3,
        }),
      ]
    }

    const setHasUpdates = (next: boolean): void => {
      if (currentHasUpdates === next) return
      currentHasUpdates = next
      if (registeredMarketActive) {
        // Force re-registration of the scoped tabs so the badge reflects the latest update state.
        registeredMarketActive = false
        syncScopedNav()
      }
    }

    syncScopedNav()
    const unsubscribePrefNav = preferenceSource.subscribe(syncScopedNav)
    const unsubscribeUpdatesNav = ctx.pluginUpdates?.state.subscribe(() => {
      setHasUpdates((ctx.pluginUpdates?.getSnapshot().count ?? 0) > 0)
    })
    ctx.effect(() => () => {
      unsubscribePrefNav()
      unsubscribeUpdatesNav?.()
      clearScopedNav()
      clearReadmeCache()
    })

    ctx.slots.inject("shell.header.actions", () =>
      ctx.slots.register(
        {
          id: "plugins-header-actions",
          slot: "shell.header.actions",
          page: "plugins",
          dictionary: pluginsDictionary,
          store: preferencesStore,
          inject: (): PluginsHeaderActionsInject => ({
            hooks: {
              location: ctx.router.current,
              preference: preferenceSource,
              activity: controller.activity,
            },
            pluginId: pluginManagerPlugin.manifest.id,
            defaultMarketUrl: ctx.packageRuntime.marketUrl?.(),
            setMarketEnabled: (enabled: boolean) => ctx.packageRuntime.setMarketEnabled?.(enabled),
            setCustomMarketUrl: (url: string) => ctx.packageRuntime.setCustomMarketUrl?.(url),
            onToggleSearch: () => {
              const snap = controller.activity.getSnapshot()
              if (snap.searchOpen) {
                controller.setSearchOpen(false)
                return
              }
              if (snap.activeTab === "installed") {
                controller.setActiveTab("categories")
                ctx.router.replace({ route: "plugins", params: { tab: "categories" } })
              }
              controller.setSearchOpen(true)
            },
          }),
        },
        PluginsHeaderActions
      )
    )

    let pullRefreshHandler: (() => Promise<void>) | undefined

    ctx.slots.declare({ name: "plugins.market.toolbar", kind: "list" })
    ctx.slots.declare({ name: "plugins.market.view", kind: "chain" })
    ctx.slots.declare({ name: "plugins.detail.footer", kind: "list" })

    ctx.ui.registerPage(
      {
        id: "plugins",
        route: "plugins",
        title: "插件",
        titleKey: "title",
        requiresProvider: false,
        parent: "me",
        dictionary: pluginsDictionary,
        children: PLUGIN_MANAGER_PAGE_CHILDREN,
        declareChildren: false,
        store: preferencesStore,
        pullRefresh: {
          onRefresh: async () => {
            if (pullRefreshHandler) {
              await pullRefreshHandler()
            } else {
              await controller.refreshPackages()
            }
          },
        },
        inject: (): PluginsPageInject => {
          return {
            enablePlugin: (id: string) => ctx.pluginManager.enable(id),
            disablePlugin: (id: string) => ctx.pluginManager.disable(id),
            isProtected: (id: string) => ctx.pluginManager.isProtected(id),
            refreshPackages: controller.refreshPackages,
            runAction: controller.runAction,
            installPackage: (input: Uint8Array | ArrayBuffer | Blob) => {
              if (!ctx.packageRuntime.installPackage) {
                throw new Error("Plugin package sideload is unavailable")
              }
              return ctx.packageRuntime.installPackage(input)
            },
            uninstallPlugin: (id: string) => {
              if (!ctx.packageRuntime.uninstall) {
                throw new Error("Plugin uninstall is unavailable")
              }
              return ctx.packageRuntime.uninstall(id)
            },
            installFromUrl: (
              url: string,
              sha256: string,
              expected: { id: string; version: string; label?: string }
            ) => ctx.packageRuntime.installFromUrl(url, sha256, expected),
            applyPluginBundle: (
              pluginIds: readonly string[],
              index: MarketplaceIndex,
              marketBaseUrl: string
            ) => ctx.packageRuntime.applyPluginBundle(pluginIds, index, marketBaseUrl),
            getMarketUrl: () => ctx.packageRuntime.marketUrl?.(),
            getAppVersion: () => ctx.packageRuntime.appVersion?.() ?? "0.0.0",
            getNativeCapabilities: () => ctx.packageRuntime.nativeCapabilities(),
            getLoadErrors: () => ctx.packageRuntime.loadErrors?.() ?? EMPTY_LOAD_ERRORS,
            getActiveShell: () => ctx.packageRuntime.getActiveShell?.(),
            getDefaultShell: () => ctx.packageRuntime.defaultShell?.(),
            setActiveShell: (shellId: string | undefined) =>
              ctx.packageRuntime.setActiveShell?.(shellId),
            getActiveTheme: () => ctx.packageRuntime.getActiveTheme?.(),
            setActiveTheme: (themeId: string | undefined) =>
              ctx.packageRuntime.setActiveTheme?.(themeId),
            openThemeSettings: () => {
              ctx.router.push({ route: "theme" })
            },
            openPluginDetail: (id: string) => {
              ctx.router.push({ route: "plugin-detail", params: { id } })
            },
            setActiveTab: controller.setActiveTab,
            setSearchOpen: controller.setSearchOpen,
            switchTab: (tab: PluginManagerTab) => {
              controller.setActiveTab(tab)
              ctx.router.replace({
                route: "plugins",
                ...(tab !== "discover" ? { params: { tab } } : {}),
              })
            },
            setHasUpdates,
            syncPluginUpdates: (index: MarketplaceIndex) => {
              void ctx.pluginUpdates?.check({ marketIndex: index })
            },
            markSessionInstalled: controller.markSessionInstalled,
            clearSessionInstalled: controller.clearSessionInstalled,
            isSafeMode: () => ctx.packageRuntime.safeMode?.() ?? false,
            hasService: (name: string) => ctx.pluginManager.hasService?.(name) ?? true,
            getPlatform: getHostPlatform,
            registerPullRefresh: (handler) => {
              pullRefreshHandler = handler
            },
            hooks: {
              location: ctx.router.current,
              states: ctx.pluginManager.state,
              ui: ctx.ui.state,
              environment: environmentSource,
              preference: preferenceSource,
              installing: installingSource,
              activity: controller.activity,
            },
          }
        },
      },
      PluginsPage
    )

    ctx.ui.registerPage(
      {
        id: "detail",
        route: "plugin-detail",
        title: "插件详情",
        titleKey: "detailTitle",
        requiresProvider: false,
        parent: "plugins",
        dictionary: pluginsDictionary,
        children: PLUGIN_DETAIL_PAGE_CHILDREN,
        declareChildren: false,
        inject: (): PluginDetailPageInject => ({
          enableMarket: ctx.packageRuntime.setMarketEnabled
            ? () => ctx.packageRuntime.setMarketEnabled?.(true)
            : undefined,
          launchAction: ({ params }) => {
            const { id, openRoute, ...rest } = params
            if (!id || !openRoute || ctx.navigation?.resolve(openRoute)?.pluginId !== id) return
            return () => ctx.router.push({ route: openRoute, params: rest })
          },
          enablePlugin: (id: string) => ctx.pluginManager.enable(id),
          disablePlugin: (id: string) => ctx.pluginManager.disable(id),
          isProtected: (id: string) => ctx.pluginManager.isProtected(id),
          runAction: controller.runAction,
          uninstallPlugin: (id: string) => {
            if (!ctx.packageRuntime.uninstall) {
              throw new Error("Plugin uninstall is unavailable")
            }
            return ctx.packageRuntime.uninstall(id)
          },
          installFromUrl: (
            url: string,
            sha256: string,
            expected: { id: string; version: string; label?: string }
          ) => ctx.packageRuntime.installFromUrl(url, sha256, expected),
          getMarketUrl: () => ctx.packageRuntime.marketUrl?.(),
          getAppVersion: () => ctx.packageRuntime.appVersion?.() ?? "0.0.0",
          getNativeCapabilities: () => ctx.packageRuntime.nativeCapabilities(),
          getLoadErrors: () => ctx.packageRuntime.loadErrors?.() ?? EMPTY_LOAD_ERRORS,
          getActiveShell: () => ctx.packageRuntime.getActiveShell?.(),
          getDefaultShell: () => ctx.packageRuntime.defaultShell?.(),
          setActiveShell: (shellId: string | undefined) =>
            ctx.packageRuntime.setActiveShell?.(shellId),
          getActiveTheme: () => ctx.packageRuntime.getActiveTheme?.(),
          setActiveTheme: (themeId: string | undefined) =>
            ctx.packageRuntime.setActiveTheme?.(themeId),
          openThemeSettings: () => {
            ctx.router.push({ route: "theme" })
          },
          markSessionInstalled: controller.markSessionInstalled,
          clearSessionInstalled: controller.clearSessionInstalled,
          hasService: (name: string) => ctx.pluginManager.hasService?.(name) ?? true,
          getPlatform: getHostPlatform,
          openPluginDetail: (id: string) => {
            ctx.router.push({ route: "plugin-detail", params: { id } })
          },
          navigateBack: () => {
            const tab = controller.activity.getSnapshot().activeTab
            const fallback = {
              route: "plugins",
              ...(tab !== "discover" ? { params: { tab } } : {}),
            }
            if (typeof window === "undefined") {
              ctx.router.replace(fallback)
              return
            }
            const state = window.history?.state as { orahakoIndex?: unknown } | null
            const index = typeof state?.orahakoIndex === "number" ? state.orahakoIndex : undefined
            const hasHistory = index !== undefined ? index > 0 : window.history.length > 1
            if (hasHistory) {
              ctx.router.back()
            } else {
              ctx.router.replace(fallback)
            }
          },
          hooks: {
            location: ctx.router.current,
            states: ctx.pluginManager.state,
            ui: ctx.ui.state,
            environment: environmentSource,
            preference: preferenceSource,
            installing: installingSource,
            activity: controller.activity,
          },
        }),
      },
      PluginDetailPage
    )

    ctx.ui.registerNavigation(pluginManagerNavSpec)
  },
})

export default pluginManagerPlugin
