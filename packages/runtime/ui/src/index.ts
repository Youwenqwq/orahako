import {
  assertContributionChildrenDeclared,
  type Context,
  declareContributionChildren,
  definePlugin,
  isStoreDefinition,
  PLUGIN_API_VERSION,
  PLUGIN_SERVICE_SCOPE,
  resolvePluginSlots,
  resolvePluginStorage,
  trackPluginRegistration,
  type ChildrenSpec,
  type DerivedComponentProps,
  type ObservableSource,
  type PageSpec,
  type PluginManifest,
  type PluginNavigationContribution,
  type PluginNavigationDefinition,
  type PluginNavigationGroupContribution,
  type PluginNavigationGroupDefinition,
  type PluginPageContribution,
  type PluginShellContribution,
  type PluginThemeContribution,
  type PluginThemeDefinition,
  type PluginUIRegistryService,
  type PluginUIService,
  type PluginUIServiceSnapshot,
  type ScopedPluginService,
  type ShellOwnerProps,
  type ShellSpec,
  type SlotComponent,
  type StoreInstance,
} from "@orahako/sdk"

export {
  APPEARANCE_RUNTIME_PLUGIN_ID,
  AppearanceRegistry,
  appearanceRuntimePlugin,
} from "./appearance"

export const UI_RUNTIME_PLUGIN_ID = "orahako.runtime.ui"

const EMPTY_UI_SNAPSHOT: PluginUIServiceSnapshot = {
  pages: [],
  navigation: [],
  navigationGroups: [],
  themes: [],
  shells: [],
}

export class PluginUIRegistry
  implements PluginUIRegistryService, ScopedPluginService<PluginUIService>
{
  readonly state: ObservableSource<PluginUIServiceSnapshot>
  private readonly listeners = new Set<() => void>()
  private readonly pages = new Map<string, PluginPageContribution>()
  private readonly routes = new Map<string, string>()
  private readonly navigation = new Map<string, PluginNavigationContribution>()
  private readonly navigationGroups = new Map<string, PluginNavigationGroupContribution>()
  private readonly themes = new Map<string, PluginThemeContribution>()
  private readonly shells = new Map<string, PluginShellContribution>()
  private cachedSnapshot: PluginUIServiceSnapshot = EMPTY_UI_SNAPSHOT
  private snapshotDirty = false
  private batchDepth = 0
  private batchDirty = false
  private generation = 0

  constructor() {
    this.state = {
      getSnapshot: this.getSnapshot,
      subscribe: this.subscribe,
    }
  }

  [PLUGIN_SERVICE_SCOPE](ctx: Context, manifest: PluginManifest): PluginUIService {
    const registerPageScoped = <
      Dict = undefined,
      const Children extends ChildrenSpec | undefined = undefined,
      Store = undefined,
      I = undefined,
    >(
      spec: PageSpec<Dict, Children, Store, I> & {
        readonly component?: SlotComponent<
          NoInfer<DerivedComponentProps<Record<string, never>, Dict, Children, Store, I>>
        >
      },
      maybeComponent?: SlotComponent<
        NoInfer<DerivedComponentProps<Record<string, never>, Dict, Children, Store, I>>
      >
    ): (() => void) =>
      trackPluginRegistration(ctx, () =>
        this.registerPageInternal(manifest, ctx, spec, maybeComponent)
      )

    const registerShellScoped = <
      Dict = undefined,
      const Children extends ChildrenSpec | undefined = undefined,
      Store = undefined,
      I = undefined,
    >(
      spec: ShellSpec<Dict, Children, Store, I> & {
        readonly component?: SlotComponent<
          NoInfer<DerivedComponentProps<ShellOwnerProps, Dict, Children, Store, I>>
        >
      },
      maybeComponent?: SlotComponent<
        NoInfer<DerivedComponentProps<ShellOwnerProps, Dict, Children, Store, I>>
      >
    ): (() => void) =>
      trackPluginRegistration(ctx, () =>
        this.registerShellInternal(manifest, ctx, spec, maybeComponent)
      )

    return {
      state: this.state,
      getSnapshot: this.getSnapshot,
      subscribe: this.subscribe,
      registerPage: registerPageScoped as PluginUIService["registerPage"],
      registerNavigation: (item) =>
        trackPluginRegistration(ctx, () => this.registerNavigationInternal(manifest.id, item)),
      registerNavigationGroup: (group) =>
        trackPluginRegistration(ctx, () =>
          this.registerNavigationGroupInternal(manifest.id, group)
        ),
      registerTheme: (theme) => {
        if (
          theme.nativeAppearance &&
          !manifest.nativeCapabilities?.includes("native.immersive-material@1")
        ) {
          throw new Error(
            "Native chrome requires a declared native.immersive-material@1 capability"
          )
        }
        return trackPluginRegistration(ctx, () => this.registerThemeInternal(manifest.id, theme))
      },
      registerShell: registerShellScoped as PluginUIService["registerShell"],
    }
  }

  getSnapshot = (): PluginUIServiceSnapshot => {
    if (this.snapshotDirty) {
      this.snapshotDirty = false
      this.cachedSnapshot = {
        pages: Array.from(this.pages.values()),
        navigation: Array.from(this.navigation.values()).sort(
          (a, b) =>
            (a.order ?? 0) - (b.order ?? 0) ||
            (a.title ?? a.titleKey ?? a.id).localeCompare(b.title ?? b.titleKey ?? b.id) ||
            a.id.localeCompare(b.id)
        ),
        navigationGroups: Array.from(this.navigationGroups.values()).sort(
          (a, b) =>
            (a.order ?? 100) - (b.order ?? 100) ||
            a.id.localeCompare(b.id) ||
            a.pluginId.localeCompare(b.pluginId)
        ),
        themes: Array.from(this.themes.values()),
        shells: Array.from(this.shells.values()),
      }
    }
    return this.cachedSnapshot
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  beginBatch(): () => void {
    this.batchDepth += 1
    let ended = false
    return () => {
      if (ended) return
      ended = true
      this.batchDepth -= 1
      if (this.batchDepth === 0 && this.batchDirty) {
        this.batchDirty = false
        this.notifyListeners()
      }
    }
  }

  batch<T>(fn: () => T): T {
    const end = this.beginBatch()
    try {
      return fn()
    } finally {
      end()
    }
  }

  findPage(pluginId: string, pageId: string): PluginPageContribution | undefined {
    return this.pages.get(`${pluginId}:${pageId}`)
  }

  findNavigation(id: string): PluginNavigationContribution | undefined {
    if (id.includes(":")) {
      return this.navigation.get(id)
    }
    return this.getSnapshot().navigation.find((item) => item.id === id)
  }

  private registerPageInternal<
    Dict = undefined,
    Children extends ChildrenSpec | undefined = undefined,
    Store = undefined,
    I = undefined,
  >(
    manifest: PluginManifest,
    registrantCtx: Context,
    spec: PageSpec<Dict, Children, Store, I> & {
      readonly component?: SlotComponent<
        NoInfer<DerivedComponentProps<Record<string, never>, Dict, Children, Store, I>>
      >
    },
    maybeComponent?: SlotComponent<
      NoInfer<DerivedComponentProps<Record<string, never>, Dict, Children, Store, I>>
    >
  ): () => void {
    if (!spec.id) {
      throw new Error("Plugin page id must not be empty")
    }
    if (spec.route !== undefined && spec.route.length === 0) {
      throw new Error("Plugin page route must not be empty")
    }
    const resolvedComponent = maybeComponent ?? spec.component
    if (typeof resolvedComponent !== "function") {
      throw new Error(`Plugin page requires a component: ${manifest.id}:${spec.id}`)
    }

    const key = `${manifest.id}:${spec.id}`
    if (this.pages.has(key)) {
      throw new Error(`Plugin UI contribution already registered: ${key}`)
    }
    if (spec.route !== undefined && this.routes.has(spec.route)) {
      throw new Error(`Plugin page route already registered: ${spec.route}`)
    }

    const registrantSlots = resolvePluginSlots(registrantCtx, manifest)
    let disposeChildren: () => void
    if (spec.declareChildren === false) {
      assertContributionChildrenDeclared(registrantSlots, spec.children)
      disposeChildren = () => {}
    } else {
      disposeChildren = declareContributionChildren(registrantSlots, spec.children)
    }

    let ownedStore: StoreInstance<unknown, Record<string, never>> | undefined
    let resolvedStore: unknown = spec.store
    if (isStoreDefinition(spec.store)) {
      try {
        ownedStore = spec.store.create(resolvePluginStorage(registrantCtx, manifest))
        resolvedStore = ownedStore
      } catch (error) {
        disposeChildren()
        throw error
      }
    }

    const registered: PluginPageContribution = {
      id: spec.id,
      pluginId: manifest.id,
      ...(spec.route !== undefined ? { route: spec.route } : {}),
      ...(spec.title !== undefined ? { title: spec.title } : {}),
      ...(spec.titleKey !== undefined ? { titleKey: spec.titleKey } : {}),
      ...(spec.capability !== undefined ? { capability: spec.capability } : {}),
      ...(spec.requiresProvider !== undefined ? { requiresProvider: spec.requiresProvider } : {}),
      ...(spec.primary !== undefined ? { primary: spec.primary } : {}),
      ...(spec.fullscreen !== undefined ? { fullscreen: spec.fullscreen } : {}),
      ...(spec.immersive !== undefined ? { immersive: spec.immersive } : {}),
      ...(spec.mobileHeader !== undefined ? { mobileHeader: spec.mobileHeader } : {}),
      ...(spec.parent !== undefined ? { parent: spec.parent } : {}),
      ...(spec.root !== undefined ? { root: spec.root } : {}),
      ...(spec.dictionary !== undefined ? { dictionary: spec.dictionary } : {}),
      ...(spec.children !== undefined ? { children: spec.children } : {}),
      ...(resolvedStore !== undefined ? { store: resolvedStore } : {}),
      ...(spec.inject !== undefined ? { inject: spec.inject } : {}),
      ...(spec.pullRefresh !== undefined ? { pullRefresh: spec.pullRefresh } : {}),
      component: resolvedComponent as SlotComponent<never>,
      generation: ++this.generation,
    }

    this.pages.set(key, registered)
    if (spec.route !== undefined) {
      this.routes.set(spec.route, key)
    }
    this.publish()

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.pages.get(key) === registered) {
        this.pages.delete(key)
        if (spec.route !== undefined && this.routes.get(spec.route) === key) {
          this.routes.delete(spec.route)
        }
        this.publish()
      }
      disposeChildren()
      ownedStore?.dispose()
      ownedStore = undefined
    }
  }

  private registerNavigationInternal(
    pluginId: string,
    item: PluginNavigationDefinition
  ): () => void {
    if (!item.id) {
      throw new Error("Plugin navigation id must not be empty")
    }
    if (!item.page) {
      throw new Error(`Plugin navigation requires a target page: ${pluginId}:${item.id}`)
    }
    const key = `${pluginId}:${item.id}`
    const registered: PluginNavigationContribution = {
      ...item,
      pluginId,
    }
    return this.registerSimple(this.navigation, key, registered)
  }

  private registerNavigationGroupInternal(
    pluginId: string,
    group: PluginNavigationGroupDefinition
  ): () => void {
    const normalizedId = group.id.trim()
    if (!normalizedId) {
      throw new Error("Plugin navigation group id must not be empty")
    }
    const key = `${pluginId}:${normalizedId}`
    const registered: PluginNavigationGroupContribution = {
      ...group,
      id: normalizedId,
      pluginId,
    }
    return this.registerSimple(this.navigationGroups, key, registered)
  }

  private registerThemeInternal(pluginId: string, theme: PluginThemeDefinition): () => void {
    if (!theme.id) {
      throw new Error("Plugin theme id must not be empty")
    }
    const key = `${pluginId}:${theme.id}`
    const registered: PluginThemeContribution = {
      ...theme,
      pluginId,
    }
    return this.registerSimple(this.themes, key, registered)
  }

  private registerShellInternal<
    Dict = undefined,
    Children extends ChildrenSpec | undefined = undefined,
    Store = undefined,
    I = undefined,
  >(
    manifest: PluginManifest,
    registrantCtx: Context,
    spec: ShellSpec<Dict, Children, Store, I> & {
      readonly component?: SlotComponent<
        NoInfer<DerivedComponentProps<ShellOwnerProps, Dict, Children, Store, I>>
      >
    },
    maybeComponent?: SlotComponent<
      NoInfer<DerivedComponentProps<ShellOwnerProps, Dict, Children, Store, I>>
    >
  ): () => void {
    if (!spec.id) {
      throw new Error("Plugin shell id must not be empty")
    }
    const resolvedComponent = maybeComponent ?? spec.component
    if (typeof resolvedComponent !== "function") {
      throw new Error(`Plugin shell requires a component: ${manifest.id}:${spec.id}`)
    }
    const key = `${manifest.id}:${spec.id}`
    if (this.shells.has(key)) {
      throw new Error(`Plugin UI contribution already registered: ${key}`)
    }

    const registrantSlots = resolvePluginSlots(registrantCtx, manifest)
    let disposeChildren: () => void
    if (spec.declareChildren === false) {
      assertContributionChildrenDeclared(registrantSlots, spec.children)
      disposeChildren = () => {}
    } else {
      disposeChildren = declareContributionChildren(registrantSlots, spec.children)
    }

    let ownedStore: StoreInstance<unknown, Record<string, never>> | undefined
    let resolvedStore: unknown = spec.store
    if (isStoreDefinition(spec.store)) {
      try {
        ownedStore = spec.store.create(resolvePluginStorage(registrantCtx, manifest))
        resolvedStore = ownedStore
      } catch (error) {
        disposeChildren()
        throw error
      }
    }

    const registered: PluginShellContribution = {
      id: spec.id,
      pluginId: manifest.id,
      name: spec.name,
      ...(spec.supportsThemes !== undefined ? { supportsThemes: spec.supportsThemes } : {}),
      ...(spec.forcedColorMode !== undefined ? { forcedColorMode: spec.forcedColorMode } : {}),
      ...(spec.dictionary !== undefined ? { dictionary: spec.dictionary } : {}),
      ...(spec.children !== undefined ? { children: spec.children } : {}),
      ...(resolvedStore !== undefined ? { store: resolvedStore } : {}),
      ...(spec.inject !== undefined ? { inject: spec.inject } : {}),
      component: resolvedComponent as SlotComponent<never>,
      generation: ++this.generation,
    }

    this.shells.set(key, registered)
    this.publish()

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.shells.get(key) === registered) {
        this.shells.delete(key)
        this.publish()
      }
      disposeChildren()
      ownedStore?.dispose()
      ownedStore = undefined
    }
  }

  private registerSimple<T>(registry: Map<string, T>, key: string, value: T): () => void {
    if (registry.has(key)) {
      throw new Error(`Plugin UI contribution already registered: ${key}`)
    }
    registry.set(key, value)
    this.publish()
    return () => {
      if (registry.get(key) !== value) return
      registry.delete(key)
      this.publish()
    }
  }

  private publish(): void {
    this.snapshotDirty = true
    if (this.batchDepth > 0) {
      this.batchDirty = true
      return
    }
    this.notifyListeners()
  }

  private notifyListeners(): void {
    if (this.listeners.size === 0) return
    for (const listener of Array.from(this.listeners)) {
      listener()
    }
  }
}

export const uiRegistryPlugin = definePlugin({
  manifest: {
    id: UI_RUNTIME_PLUGIN_ID,
    name: "界面注册表",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "runtime",
    entry: "index.js",
    description: "插件页面、导航、主题与 Shell 的根注册表",
    provides: ["ui"],
  },
  optionalInject: ["slots", "storage"],
  apply(ctx) {
    ctx.set("ui", new PluginUIRegistry())
  },
})
