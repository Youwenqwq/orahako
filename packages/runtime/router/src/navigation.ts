import type { Context } from "@cordisjs/core"
import {
  canonicalSemanticRoute,
  createObservableSource,
  definePlugin,
  PLUGIN_API_VERSION,
  PLUGIN_SERVICE_SCOPE,
  trackPluginRegistration,
  type NavigationFilter,
  type NavigationSources,
  type NavigationTarget,
  type ObservableSource,
  type PluginManifest,
  type PluginNavigationContribution,
  type PluginNavigationDefinition,
  type PluginNavigationScope,
  type PluginNavigationService,
  type PluginUIService,
  type ScopedPluginService,
} from "@orahako/sdk"
import {
  navigationForScope,
  pageAvailable,
  resolvePrimaryTarget,
  resolveSemanticTarget,
  semanticTargetHref,
  type SemanticNavSources,
} from "./resolvers"

export const NAVIGATION_RUNTIME_PLUGIN_ID = "orahako.runtime.navigation"

export interface NavigationRuntimeConfig {
  readonly fallbackHref?: string
  readonly [key: string]: unknown
}

export type NavigationUISource = Pick<PluginUIService, "state" | "getSnapshot">

export class NavigationRuntimeService
  implements PluginNavigationService, ScopedPluginService<PluginNavigationService>
{
  readonly state: ObservableSource<number>
  private readonly stateSource = createObservableSource<number>(0)
  private readonly filters = new Set<NavigationFilter>()
  private readonly unsubscribeUI: () => void
  private cacheRevision = -1
  private scopeCache = new Map<string, readonly PluginNavigationContribution[]>()
  private resolveCache = new Map<string, NavigationTarget | undefined>()
  private cachedSources: SemanticNavSources | null = null
  private cachedPageByKey: Map<
    string,
    PluginUIService["state"] extends never ? never : SemanticNavSources["pages"][number]
  > | null = null

  constructor(
    private readonly ui: NavigationUISource,
    private readonly fallbackHref?: string
  ) {
    this.state = {
      getSnapshot: this.stateSource.getSnapshot,
      subscribe: this.stateSource.subscribe,
    }
    this.unsubscribeUI = this.ui.state.subscribe(() => {
      this.bump()
    })
  }

  [PLUGIN_SERVICE_SCOPE](ctx: Context, _manifest: PluginManifest): PluginNavigationService {
    const forScope = this.forScope.bind(this)
    return {
      state: this.state,
      sources: this.sources,
      resolve: this.resolve,
      primary: this.primary,
      landing: this.landing,
      available: this.available,
      forScope,
      registerFilter: (filter) => trackPluginRegistration(ctx, () => this.registerFilter(filter)),
    }
  }

  sources = (): NavigationSources => {
    const { pages, navigation } = this.ui.getSnapshot()
    return {
      pages,
      navigation,
      ...(this.fallbackHref !== undefined ? { fallbackHref: this.fallbackHref } : {}),
    }
  }

  resolve = (id: string): NavigationTarget | undefined => {
    id = canonicalSemanticRoute(id)
    this.ensureCacheFresh()
    if (this.resolveCache.has(id)) {
      return this.resolveCache.get(id)
    }
    const internalSources = this.internalSources()
    const target = resolveSemanticTarget(id, internalSources)
    if (!target) {
      this.resolveCache.set(id, undefined)
      return undefined
    }
    const page = this.cachedPageByKey?.get(`${target.pluginId}:${target.pageId}`)
    const result: NavigationTarget = {
      pluginId: target.pluginId,
      pageId: target.pageId,
      source: page?.route === id ? "page" : "navigation",
    }
    this.resolveCache.set(id, result)
    return result
  }

  primary = (): NavigationTarget | undefined => {
    const target = resolvePrimaryTarget(this.internalSources())
    return target ? { ...target, source: "page" } : undefined
  }

  landing = (preference: string): string => {
    const target = this.resolve(preference) ?? this.primary()
    return target ? semanticTargetHref(target) : (this.fallbackHref ?? "")
  }

  available = (pluginId: string, pageId: string): boolean => {
    const sources = this.internalSources()
    const page = sources.pages.find(
      (candidate) => candidate.pluginId === pluginId && candidate.id === pageId
    )
    return page ? pageAvailable(sources, page) : false
  }

  forScope<T extends PluginNavigationDefinition = PluginNavigationContribution>(
    scope: PluginNavigationScope,
    pluginId?: string
  ): readonly T[]
  forScope(
    scope: PluginNavigationScope,
    pluginId?: string
  ): readonly PluginNavigationContribution[] {
    this.ensureCacheFresh()
    const cacheKey = `${scope}:${pluginId ?? ""}`
    const cached = this.scopeCache.get(cacheKey)
    if (cached) return cached
    const { navigation } = this.ui.getSnapshot()
    const sources = this.internalSources()
    const filterSources = {
      pages: sources.pages,
      filters: sources.filters,
    }
    const result =
      scope === "app"
        ? navigationForScope(navigation, "app", filterSources, pluginId)
        : navigationForScope(navigation, "plugin", filterSources, pluginId)
    this.scopeCache.set(cacheKey, result)
    return result
  }

  registerFilter = (filter: NavigationFilter): (() => void) => {
    this.filters.add(filter)
    this.bump()
    let removed = false
    return () => {
      if (removed) return
      removed = true
      if (this.filters.delete(filter)) {
        this.bump()
      }
    }
  }

  dispose(): void {
    this.unsubscribeUI()
    this.filters.clear()
  }

  private ensureCacheFresh(): void {
    const rev = this.stateSource.getSnapshot()
    if (this.cacheRevision === rev) return
    this.cacheRevision = rev
    this.scopeCache.clear()
    this.resolveCache.clear()
    this.cachedSources = null
    this.cachedPageByKey = null
  }

  private internalSources(): SemanticNavSources {
    this.ensureCacheFresh()
    if (this.cachedSources) return this.cachedSources
    const { pages, navigation } = this.ui.getSnapshot()
    const pageByKey = new Map<string, SemanticNavSources["pages"][number]>()
    for (const page of pages) {
      pageByKey.set(`${page.pluginId}:${page.id}`, page)
    }
    this.cachedPageByKey = pageByKey
    this.cachedSources = {
      pages,
      navigation,
      filters: Array.from(this.filters),
      ...(this.fallbackHref !== undefined ? { fallbackHref: this.fallbackHref } : {}),
    }
    return this.cachedSources
  }

  private bump(): void {
    this.stateSource.set((value) => value + 1)
  }
}

export const navigationRuntimePlugin = definePlugin({
  manifest: {
    id: NAVIGATION_RUNTIME_PLUGIN_ID,
    name: "导航服务",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "runtime",
    entry: "index.js",
    description: "由 UI 注册表与过滤规则解析语义路由、默认首页与作用域导航",
    provides: ["navigation"],
  },
  inject: ["ui"],
  configSchema: {
    type: "object",
    properties: {
      fallbackHref: { type: "string", minLength: 1 },
    },
    additionalProperties: false,
  },
  apply(ctx, config: NavigationRuntimeConfig = {}) {
    const service = new NavigationRuntimeService(ctx.ui, config.fallbackHref)
    ctx.effect(() => () => {
      service.dispose()
    })
    ctx.set("navigation", service)
  },
})
