import type { ComponentType, ReactNode } from "react"
import type { AppearanceResolvedColorMode } from "./appearance"
import type { ObservableSource } from "./observable"
import type { ChildrenSpec, DerivedComponentProps, SlotComponent, ValidInject } from "./slots"

export type PluginIcon = ComponentType<{ className?: string }>

export interface PageSpec<
  Dict = undefined,
  Children extends ChildrenSpec | undefined = undefined,
  Store = undefined,
  I = undefined,
> {
  readonly id: string
  /** Stable semantic route used by shells, deep links, and PWA shortcuts. */
  readonly route?: string
  readonly title?: string
  readonly titleKey?: string
  readonly capability?: string
  /** Defaults to true; provider-independent tools must opt out explicitly. */
  readonly requiresProvider?: boolean
  readonly primary?: boolean
  /** Hides bottom navigation. */
  readonly fullscreen?: boolean
  /** Hides all shell navigation, including the header and sidebar. The page provides its own exit. */
  readonly immersive?: boolean
  /**
   * Mobile header presentation for primary pages without back navigation.
   * "large" uses an inline large title that collapses on scroll (default);
   * "compact" keeps a single-row bar for dense views such as timetables.
   */
  readonly mobileHeader?: "large" | "compact"
  readonly parent?: string
  readonly root?: boolean
  readonly dictionary?: Dict
  readonly children?: Children
  /**
   * When false, assumes all child slots in `children` are already declared in the
   * slot registry (e.g. shared across multiple pages of the same plugin) and
   * verifies them instead of declaring them. Defaults to true.
   */
  readonly declareChildren?: boolean
  readonly store?: Store
  /**
   * Returns renderer data; capture declared services in the `apply` closure.
   * No Context is passed so contributions cannot escape their plugin scope.
   */
  readonly inject?: () => ValidInject<I>
  /**
   * Declarative page-level refresh. The host owns the presentation across form
   * factors (touch pull-to-refresh gesture on mobile, header button on desktop,
   * or header button on both when `gesture: false`), indicator, and threshold
   * haptics; the page only supplies the refresh work.
   * Rejected refreshes are swallowed here, so the page must report its own errors.
   */
  readonly pullRefresh?: PagePullRefresh
}

/** Refresh work bound to a page's declarative page-level refresh. */
export interface PagePullRefresh {
  readonly onRefresh: () => Promise<void> | void
  /**
   * Whether the touch pull-to-refresh gesture is enabled on mobile. Defaults to true.
   * Set to false on pages with conflicting gestures (e.g. draggable canvases/maps)
   * to disable the touch gesture and show the unified header refresh button on both
   * mobile and desktop.
   */
  readonly gesture?: boolean
  /** Whether the gesture fires threshold and completion haptics. Defaults to true. */
  readonly haptics?: boolean
}

export interface PluginPageContribution {
  readonly id: string
  readonly pluginId: string
  readonly route?: string
  readonly title?: string
  readonly titleKey?: string
  readonly capability?: string
  readonly requiresProvider?: boolean
  readonly primary?: boolean
  readonly fullscreen?: boolean
  readonly immersive?: boolean
  readonly mobileHeader?: "large" | "compact"
  readonly parent?: string
  readonly root?: boolean
  readonly dictionary?: unknown
  readonly children?: ChildrenSpec
  readonly store?: unknown
  readonly inject?: () => unknown
  readonly pullRefresh?: PagePullRefresh
  readonly component: SlotComponent<never>
  readonly generation: number
}

export type PluginNavigationGroup = string

export type PluginNavigationGroupLayout = "list" | "grid"

export interface PluginNavigationGroupDefinition {
  readonly id: PluginNavigationGroup
  readonly title?: string
  readonly titleKey?: string
  readonly dictionary?: unknown
  readonly order?: number
  /** Preferred layout in navigation surfaces such as the Me page ("list" by default). */
  readonly layout?: PluginNavigationGroupLayout
}

export interface PluginNavigationGroupContribution extends PluginNavigationGroupDefinition {
  readonly pluginId: string
}

export type PluginNavigationParams = Readonly<Record<string, string | number>>

interface PluginNavigationBase {
  readonly id: string
  readonly title?: string
  readonly titleKey?: string
  readonly page: string
  /** Query parameters identifying a section within the target page. */
  readonly params?: PluginNavigationParams
  readonly icon: PluginIcon
  /** Optional plugin-owned indicator, such as an unread count. */
  readonly badge?: ComponentType
  readonly order?: number
  readonly capability?: string
}

export interface PluginAppNavigationDefinition extends PluginNavigationBase {
  /** Application navigation participates in global routes and the dashboard home. */
  readonly scope?: "app"
  readonly group: PluginNavigationGroup
  readonly primary?: boolean
  /**
   * Whether this item appears in desktop sidebar navigation. Defaults to true.
   * Set to false when a dedicated `shell.sidebar.footer` entry already represents
   * the same destination on desktop while keeping mobile primary tab navigation.
   */
  readonly sidebar?: boolean
}

export interface PluginScopedNavigationDefinition extends PluginNavigationBase {
  /** Plugin navigation replaces mobile primary tabs while this plugin is active. */
  readonly scope: "plugin"
  readonly group?: never
  readonly primary?: never
}

export type PluginNavigationDefinition =
  PluginAppNavigationDefinition | PluginScopedNavigationDefinition

export type PluginNavigationContribution = PluginNavigationDefinition & {
  readonly pluginId: string
}

/** Mobile chrome is owned by the shell. A theme can render these controls only on a compatible host. */
export interface NativeChromeProps {
  readonly kind: "tabs" | "back" | "menu"
  readonly labels: readonly string[]
  readonly selected: number
  readonly onSelect: (index: number) => void
  readonly fallback: ReactNode
}

export interface PluginThemeDefinition {
  readonly nativeAppearance?: { readonly chrome: ComponentType<NativeChromeProps> }
  readonly id: string
  readonly name: string
  readonly css: string
  /** Optional forced light/dark mode while this theme is active. */
  readonly forcedColorMode?: AppearanceResolvedColorMode
}

export type PluginThemeContribution = PluginThemeDefinition & {
  readonly pluginId: string
}

export interface RenderPageOptions {
  /** Fallback rendered when the page contribution throws or is unavailable. */
  readonly fallback?: ReactNode
}

export interface ShellOwnerProps {
  readonly children?: ReactNode
  /** Select another registered shell; undefined restores the default shell. */
  selectShell(id?: string): void
  /**
   * Render any registered plugin page through the host's single UI renderer,
   * with its own error boundary, scoped i18n, store, and inject share.
   * Useful for multi-window or split-pane shells.
   */
  renderPage(pluginId: string, pageId: string, options?: RenderPageOptions): ReactNode
}

export interface ShellSpec<
  Dict = undefined,
  Children extends ChildrenSpec | undefined = undefined,
  Store = undefined,
  I = undefined,
> {
  readonly id: string
  readonly name: string
  /**
   * Whether this shell consumes host theme CSS overrides (`registerTheme`).
   * Defaults to false so self-styled third-party shells are isolated from host themes.
   */
  readonly supportsThemes?: boolean
  /**
   * Optional forced light/dark mode while this shell is active (for example,
   * light-only retro shells). Host appearance respects this without overwriting
   * the user's saved color mode preference.
   */
  readonly forcedColorMode?: AppearanceResolvedColorMode
  readonly dictionary?: Dict
  readonly children?: Children
  /**
   * When false, the shell validates that every child slot is already declared
   * instead of declaring it. Public shell slots shared by multiple shells should
   * be claimed through `ctx.slots.declare` and registered with `false`.
   */
  readonly declareChildren?: boolean
  readonly store?: Store
  /** Returns renderer data from the `apply` closure; no Context escapes. */
  readonly inject?: () => ValidInject<I>
}

export interface PluginShellContribution {
  readonly id: string
  readonly pluginId: string
  readonly name: string
  readonly supportsThemes?: boolean
  readonly forcedColorMode?: AppearanceResolvedColorMode
  readonly dictionary?: unknown
  readonly children?: ChildrenSpec
  readonly store?: unknown
  readonly inject?: () => unknown
  readonly component: SlotComponent<never>
  readonly generation: number
}

export interface PluginUIServiceSnapshot {
  readonly pages: readonly PluginPageContribution[]
  readonly navigation: readonly PluginNavigationContribution[]
  readonly navigationGroups: readonly PluginNavigationGroupContribution[]
  readonly themes: readonly PluginThemeContribution[]
  readonly shells: readonly PluginShellContribution[]
}

export interface PluginUIService {
  readonly state: ObservableSource<PluginUIServiceSnapshot>
  getSnapshot(): PluginUIServiceSnapshot
  subscribe(listener: () => void): () => void
  registerPage<
    Dict = undefined,
    const Children extends ChildrenSpec | undefined = undefined,
    Store = undefined,
    I = undefined,
  >(
    spec: PageSpec<Dict, Children, Store, I>,
    Component: SlotComponent<
      NoInfer<DerivedComponentProps<Record<string, never>, Dict, Children, Store, I>>
    >
  ): () => void
  registerPage<
    Dict = undefined,
    const Children extends ChildrenSpec | undefined = undefined,
    Store = undefined,
    I = undefined,
  >(
    spec: PageSpec<Dict, Children, Store, I> & {
      readonly component: SlotComponent<
        NoInfer<DerivedComponentProps<Record<string, never>, Dict, Children, Store, I>>
      >
    }
  ): () => void
  registerNavigation(item: PluginNavigationDefinition): () => void
  registerNavigationGroup(group: PluginNavigationGroupDefinition): () => void
  registerTheme(theme: PluginThemeDefinition): () => void
  registerShell<
    Dict = undefined,
    const Children extends ChildrenSpec | undefined = undefined,
    Store = undefined,
    I = undefined,
  >(
    spec: ShellSpec<Dict, Children, Store, I>,
    Component: SlotComponent<
      NoInfer<DerivedComponentProps<ShellOwnerProps, Dict, Children, Store, I>>
    >
  ): () => void
  registerShell<
    Dict = undefined,
    const Children extends ChildrenSpec | undefined = undefined,
    Store = undefined,
    I = undefined,
  >(
    spec: ShellSpec<Dict, Children, Store, I> & {
      readonly component: SlotComponent<
        NoInfer<DerivedComponentProps<ShellOwnerProps, Dict, Children, Store, I>>
      >
    }
  ): () => void
}

/** Host-facing read contract for the active UI registry implementation. */
export interface PluginUIRegistryService {
  readonly state: ObservableSource<PluginUIServiceSnapshot>
  getSnapshot(): PluginUIServiceSnapshot
  subscribe(listener: () => void): () => void
  findPage(pluginId: string, pageId: string): PluginPageContribution | undefined
  findNavigation(id: string): PluginNavigationContribution | undefined
}
