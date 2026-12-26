import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  type RefObject,
} from "react"
import { ArrowLeft, Moon, RefreshCw, Settings, Sun } from "lucide-react"
import {
  BackLayerProvider,
  Button,
  cn,
  handleSpaClick,
  HapticsProvider,
  ImageSaveProvider,
  type FetchImageHandler,
  type SaveImageHandler,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  Toaster,
  TooltipProvider,
  useSidebar,
  type CSSCustomProperties,
  type RegisterBackLayer,
} from "@orahako/ui-primitives"
import {
  STANDARD_SHELL_SLOTS,
  type AppearanceColorMode,
  type AppearanceSnapshot,
  type DerivedComponentProps,
  type HapticEffect,
  type ObservableSource,
  type PluginThemeDefinition,
  type NativeChromeProps,
  type PluginLocale,
  type PluginHostPreferenceSnapshot,
  type PluginPageContribution,
  type PluginUIServiceSnapshot,
  type PluginUpdatesSnapshot,
  type RouteLocation,
  type ShellOwnerProps,
  type SlotComponent,
} from "@orahako/sdk"
import "./slots-declare"
import { OrahakoBrandMark } from "./brand-mark"
import type { ShellDictionary } from "./dictionary"
import type { ShellMobileTab, ShellSidebarGroup, ShellSidebarItem } from "./nav-helpers"
import { buildDynamicColorCss, parseHexToDynamicColorSeed } from "./dynamic-color"
import { PAGE_TRANSITION_STYLE, resolvePageOutletTransitionMode } from "./page-transition"
import {
  buildCardStyleCss,
  computeCardBgOpacity,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  type AppearanceStoreInstance,
  type BackgroundStyle,
  type CardStyle,
} from "./store"

export const defaultShellChildren = STANDARD_SHELL_SLOTS

export interface ResolvedShellChrome {
  readonly activePage: PluginPageContribution | undefined
  readonly pageTitle: string
  readonly showBack: boolean
  readonly showDesktopBack: boolean
  readonly fullscreen: boolean
  readonly routeKey: string
  readonly mainGroups: readonly ShellSidebarGroup[]
  readonly accountItems: readonly ShellSidebarItem[]
  readonly mobileTabs: readonly ShellMobileTab[]
  readonly pluginTabs: readonly ShellMobileTab[]
}

export interface DefaultShellInject {
  readonly supportsNativeChrome?: boolean
  readonly hooks: {
    readonly location: ObservableSource<RouteLocation>
    readonly ui: ObservableSource<PluginUIServiceSnapshot>
    readonly navRevision: ObservableSource<number>
    readonly backgroundUrl: ObservableSource<string | null>
    readonly preference: ObservableSource<PluginHostPreferenceSnapshot>
    readonly appearance: ObservableSource<AppearanceSnapshot>
    readonly pluginUpdates: ObservableSource<PluginUpdatesSnapshot>
  }
  readonly setColorMode: (colorMode: AppearanceColorMode) => void
  readonly syncThemeColor?: () => void
  readonly performHaptic: (effect: HapticEffect) => void
  readonly saveImage?: SaveImageHandler
  readonly fetchImage?: FetchImageHandler
  readonly getAppName: (locale: PluginLocale) => string
  readonly appIconUrl?: string
  readonly getStartupPreference: () => string
  readonly resolveChrome: (
    location: RouteLocation,
    uiSnapshot: PluginUIServiceSnapshot,
    locale: PluginLocale
  ) => ResolvedShellChrome
  readonly settingsHref: string
  readonly navigateToSettings: () => void
  readonly handleBack: (activePage: PluginPageContribution | undefined) => void
  readonly registerBackHandler: RegisterBackLayer
}

export type DefaultShellProps = DerivedComponentProps<
  ShellOwnerProps,
  ShellDictionary,
  typeof defaultShellChildren,
  AppearanceStoreInstance,
  DefaultShellInject
>

function readInitialSidebarOpen(): boolean {
  if (typeof document === "undefined" || typeof document.cookie !== "string") {
    return true
  }
  return !document.cookie.split("; ").includes("sidebar_state=false")
}

function SidebarResizeHandle({
  ariaLabel,
  onCommitWidth,
}: {
  readonly ariaLabel: string
  readonly onCommitWidth: (width: number) => void
}) {
  const { state, setOpen, isMobile } = useSidebar()
  const activeCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.()
      activeCleanupRef.current = null
    }
  }, [])

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      activeCleanupRef.current?.()
      activeCleanupRef.current = null

      const needExpand = state === "collapsed"
      if (needExpand) setOpen(true)

      const handle = event.currentTarget
      const wrapper = handle.closest<HTMLElement>("[data-slot=sidebar-wrapper]")
      const gap = wrapper?.querySelector<HTMLElement>("[data-slot=sidebar-gap]")
      const container = wrapper?.querySelector<HTMLElement>("[data-slot=sidebar-container]")
      if (!wrapper) return

      const startX = event.clientX
      const startWidth = needExpand
        ? DEFAULT_SIDEBAR_WIDTH
        : (gap?.getBoundingClientRect().width ?? DEFAULT_SIDEBAR_WIDTH)

      gap?.classList.add("transition-none!")
      container?.classList.add("transition-none!")
      document.body.style.cursor = "col-resize"
      document.body.style.userSelect = "none"

      const onPointerMove = (moveEvent: PointerEvent) => {
        const width = Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, Math.round(startWidth + moveEvent.clientX - startX))
        )
        wrapper.style.setProperty("--sidebar-width", `${width}px`)
      }

      const cleanupListeners = () => {
        document.removeEventListener("pointermove", onPointerMove)
        document.removeEventListener("pointerup", onPointerUp)
        document.removeEventListener("pointercancel", onPointerUp)
        gap?.classList.remove("transition-none!")
        container?.classList.remove("transition-none!")
        document.body.style.cursor = ""
        document.body.style.userSelect = ""
        if (activeCleanupRef.current === cleanupListeners) {
          activeCleanupRef.current = null
        }
      }

      const onPointerUp = () => {
        cleanupListeners()
        const finalWidth = gap?.getBoundingClientRect().width ?? startWidth
        onCommitWidth(finalWidth)
      }

      activeCleanupRef.current = cleanupListeners
      document.addEventListener("pointermove", onPointerMove)
      document.addEventListener("pointerup", onPointerUp)
      document.addEventListener("pointercancel", onPointerUp)
    },
    [onCommitWidth, setOpen, state]
  )

  if (isMobile) return null

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onDoubleClick={() => setOpen(false)}
      className="absolute inset-y-0 -right-2 z-20 hidden w-4 cursor-col-resize touch-none justify-center after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:bg-transparent after:transition-colors hover:after:bg-sidebar-border md:flex"
    />
  )
}

function BackgroundLayer({
  backgroundUrl,
  hasBackground,
  backgroundStyle,
  overlayOpacity,
  blurAmount,
  cardStyle,
  cardOpacity,
}: {
  readonly backgroundUrl: string | null
  readonly hasBackground: boolean
  readonly backgroundStyle: BackgroundStyle
  readonly overlayOpacity: number
  readonly blurAmount: number
  readonly cardStyle: CardStyle
  readonly cardOpacity: number
}) {
  useEffect(() => {
    if (typeof document === "undefined" || !document.documentElement?.style) return
    const opacityValue = computeCardBgOpacity(hasBackground, cardStyle, cardOpacity)
    document.documentElement.style.setProperty("--card-bg-opacity", opacityValue)
  }, [hasBackground, cardStyle, cardOpacity])

  useEffect(() => {
    return () => {
      document.documentElement?.style?.setProperty("--card-bg-opacity", "1")
    }
  }, [])

  const [lockedHeight, setLockedHeight] = useState<number | null>(() => {
    if (typeof window === "undefined" || typeof window.innerHeight !== "number") return null
    const isCoarse =
      typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches
    return isCoarse && window.innerHeight > 0 ? window.innerHeight : null
  })

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return
    const isCoarsePointer = () =>
      typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches

    let lastWidth = window.innerWidth
    const syncHeight = () => {
      if (!isCoarsePointer()) {
        setLockedHeight(null)
        lastWidth = window.innerWidth
        return
      }
      const nextWidth = window.innerWidth
      const nextHeight = window.innerHeight
      if (nextHeight <= 0) return
      if (nextWidth !== lastWidth) {
        lastWidth = nextWidth
        setLockedHeight(nextHeight)
        return
      }
      setLockedHeight((prev) => (prev === null || nextHeight > prev ? nextHeight : prev))
    }

    syncHeight()
    window.addEventListener("resize", syncHeight)
    return () => {
      window.removeEventListener("resize", syncHeight)
    }
  }, [])

  const containerStyle = useMemo<CSSProperties | undefined>(
    () => (lockedHeight !== null ? { height: `${lockedHeight}px` } : undefined),
    [lockedHeight]
  )

  const imageStyle = useMemo<CSSProperties | undefined>(
    () =>
      backgroundUrl
        ? {
            backgroundImage: `url(${backgroundUrl})`,
            backgroundSize: "cover",
            backgroundPosition: "center",
            ...(backgroundStyle === "blur-overlay"
              ? {
                  filter: `blur(${blurAmount}px)`,
                  inset: `${-blurAmount * 2}px`,
                }
              : {}),
          }
        : undefined,
    [backgroundUrl, backgroundStyle, blurAmount]
  )

  const overlayStyle = useMemo<CSSProperties>(
    () => ({
      backgroundColor: `color-mix(in oklch, var(--background) ${overlayOpacity}%, transparent)`,
    }),
    [overlayOpacity]
  )

  const cardCss = useMemo(
    () =>
      buildCardStyleCss(cardStyle, cardOpacity, {
        skipBackdropBlur: backgroundStyle === "blur-overlay",
      }),
    [cardStyle, cardOpacity, backgroundStyle]
  )

  if (!backgroundUrl) return null

  return (
    <>
      <div
        aria-hidden="true"
        data-shell-background=""
        className="fixed inset-x-0 top-0 -z-10 h-lvh min-h-full overflow-hidden"
        style={containerStyle}
      >
        <div className="absolute inset-0" style={imageStyle} />
        <div className="absolute inset-0" style={overlayStyle} />
      </div>
      {cardCss && <style data-shell-card-style={cardStyle}>{cardCss}</style>}
    </>
  )
}

function ProgressiveScrim({
  direction,
  hasBackground,
  className,
  dataSlot,
  containerRef,
}: {
  readonly direction: "top" | "bottom"
  readonly hasBackground: boolean
  readonly className?: string
  readonly dataSlot: "header" | "bottom"
  readonly containerRef?: Ref<HTMLDivElement>
}) {
  const gradDir = direction === "top" ? "to bottom" : "to top"

  const gradientStyle = useMemo<CSSProperties>(
    () =>
      hasBackground
        ? {
            opacity: "var(--scrim-opacity, 1)",
            backgroundImage: `linear-gradient(${gradDir}, color-mix(in oklch, var(--background) 56%, transparent) 0%, color-mix(in oklch, var(--background) 32%, transparent) 55%, transparent 100%)`,
          }
        : {
            opacity: "var(--scrim-opacity, 1)",
            backgroundImage: `linear-gradient(${gradDir}, color-mix(in oklch, var(--background) 96%, transparent) 0%, color-mix(in oklch, var(--background) 88%, transparent) 44%, color-mix(in oklch, var(--background) 52%, transparent) 74%, transparent 100%)`,
          },
    [gradDir, hasBackground]
  )

  const blurLayerStyle = useMemo<CSSProperties | undefined>(
    () =>
      hasBackground
        ? {
            opacity: "var(--scrim-opacity, 1)",
            transform: "translateZ(0)",
            backdropFilter: "blur(16px) saturate(1.2)",
            WebkitBackdropFilter: "blur(16px) saturate(1.2)",
            maskImage: `linear-gradient(${gradDir}, black 0%, black 48%, rgba(0, 0, 0, 0.4) 76%, transparent 100%)`,
            WebkitMaskImage: `linear-gradient(${gradDir}, black 0%, black 48%, rgba(0, 0, 0, 0.4) 76%, transparent 100%)`,
          }
        : undefined,
    [gradDir, hasBackground]
  )

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      {...(dataSlot === "header"
        ? { "data-shell-header-scrim": "" }
        : { "data-shell-bottom-scrim": "" })}
      className={cn("pointer-events-none absolute -z-10", className)}
    >
      {blurLayerStyle && <div className="absolute inset-0" style={blurLayerStyle} />}
      <div className="absolute inset-0" style={gradientStyle} />
    </div>
  )
}

function useBottomChromeInsets(
  navRef: RefObject<HTMLElement | null>,
  dockRef: RefObject<HTMLDivElement | null>,
  hasNav: boolean,
  hasDock: boolean
): void {
  useLayoutEffect(() => {
    if (typeof document === "undefined" || !document.documentElement?.style) return
    const root = document.documentElement
    return () => {
      root.style.removeProperty("--mobile-bottom-nav-height")
      root.style.removeProperty("--shell-dock-height")
      root.style.removeProperty("--shell-bottom-inset")
    }
  }, [])

  useLayoutEffect(() => {
    if (typeof document === "undefined" || !document.documentElement?.style) return
    const root = document.documentElement
    const nav = hasNav ? navRef.current : null
    const dock = hasDock ? dockRef.current : null

    const sync = () => {
      const navHeight = nav?.getBoundingClientRect?.().height ?? 0
      const dockHeight = dock?.getBoundingClientRect?.().height ?? 0
      const totalHeight = navHeight + dockHeight

      if (navHeight > 0) {
        root.style.setProperty("--mobile-bottom-nav-height", `${navHeight}px`)
      } else {
        root.style.removeProperty("--mobile-bottom-nav-height")
      }

      if (dockHeight > 0) {
        root.style.setProperty("--shell-dock-height", `${dockHeight}px`)
      } else {
        root.style.removeProperty("--shell-dock-height")
      }

      if (totalHeight > 0) {
        root.style.setProperty("--shell-bottom-inset", `${totalHeight}px`)
      } else {
        root.style.removeProperty("--shell-bottom-inset")
      }
    }

    sync()

    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(sync)
      if (nav) observer.observe(nav, { box: "border-box" })
      if (dock) observer.observe(dock, { box: "border-box" })
      return () => {
        observer.disconnect()
      }
    }
  }, [navRef, dockRef, hasNav, hasDock])
}

class NativeControl extends Component<
  NativeChromeProps & {
    component: NonNullable<PluginThemeDefinition["nativeAppearance"]>["chrome"]
  }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    const { component: Chrome, ...props } = this.props
    return this.state.failed ? props.fallback : <Chrome {...props} />
  }
}

function MobileBottomNav({
  nativeAppearance,
  navRef,
  tabs,
  hasBackground,
  ariaLabel,
}: {
  readonly nativeAppearance?: PluginThemeDefinition["nativeAppearance"]
  readonly navRef: RefObject<HTMLElement | null>
  readonly tabs: readonly ShellMobileTab[]
  readonly hasBackground: boolean
  readonly ariaLabel: string
}) {
  if (tabs.length === 0) return null
  const NativeChrome = nativeAppearance?.chrome

  const useNativeTabs = !!NativeChrome && tabs.length <= 8
  const fallback = (
    <>
      <ProgressiveScrim
        direction="bottom"
        dataSlot="bottom"
        hasBackground={hasBackground}
        className="inset-x-0 -top-3 bottom-0"
      />
      {tabs.map((tab) => {
        const Icon = tab.icon
        const BadgeComponent = tab.badge
        return (
          <a
            key={`${tab.pluginId}:${tab.id}`}
            href={tab.href}
            onClick={(event) => {
              handleSpaClick(event, tab.onNavigate)
            }}
            className={cn(
              "group flex flex-col items-center justify-center gap-0.5 py-0.5 text-[11px] transition-colors",
              tab.isActive ? "font-semibold text-primary" : "font-medium text-muted-foreground"
            )}
            aria-current={tab.isActive ? "page" : undefined}
          >
            <span
              className={cn(
                "relative flex h-7 w-13 items-center justify-center rounded-full transition-colors duration-200",
                tab.isActive
                  ? "bg-primary/12 text-primary dark:bg-primary/18"
                  : "group-active:bg-primary/[0.06]"
              )}
            >
              <Icon
                className={cn("size-[19px]", tab.isActive ? "stroke-[2.2]" : "stroke-[1.85]")}
              />
              {BadgeComponent ? <BadgeComponent /> : null}
            </span>
            <span className="leading-tight">{tab.label}</span>
          </a>
        )
      })}
    </>
  )
  return (
    <nav
      ref={navRef}
      data-shell-bottom-nav=""
      className="fixed inset-x-0 bottom-0 z-40 grid px-2 pt-2 pb-[calc(0.375rem+var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))] md:hidden"
      style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
      aria-label={ariaLabel}
    >
      {useNativeTabs ? (
        <NativeControl
          component={NativeChrome}
          kind="tabs"
          labels={tabs.map((tab) => tab.label)}
          selected={tabs.findIndex((tab) => tab.isActive)}
          onSelect={(index) => tabs[index]?.onNavigate()}
          fallback={fallback}
        />
      ) : (
        fallback
      )}
    </nav>
  )
}

function DesktopPluginTabs({
  tabs,
  ariaLabel,
}: {
  readonly tabs: readonly ShellMobileTab[]
  readonly ariaLabel: string
}) {
  if (tabs.length <= 1) return null

  return (
    <nav
      data-shell-plugin-tabs=""
      aria-label={ariaLabel}
      className="hidden min-w-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto md:flex [&::-webkit-scrollbar]:hidden"
    >
      <span aria-hidden="true" className="mx-1.5 h-4 w-px shrink-0 bg-border/80" />
      {tabs.map((tab) => {
        const Icon = tab.icon
        const BadgeComponent = tab.badge
        return (
          <a
            key={`${tab.pluginId}:${tab.id}`}
            href={tab.href}
            onClick={(event) => {
              handleSpaClick(event, tab.onNavigate)
            }}
            aria-current={tab.isActive ? "page" : undefined}
            className={cn(
              "relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
              tab.isActive
                ? "bg-primary/12 text-primary dark:bg-primary/18"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            )}
          >
            <span className="relative inline-flex items-center justify-center">
              <Icon className="size-3.5" />
              {BadgeComponent ? <BadgeComponent /> : null}
            </span>
            <span>{tab.label}</span>
          </a>
        )
      })}
    </nav>
  )
}

export const DefaultShell: SlotComponent<DefaultShellProps> = (props) => {
  const { t, locale, renderSlot, renderSlotChain, useStore, actions } = props
  const location = props.useLocation()
  const uiSnapshot = props.useUi()
  const navRevision = props.useNavRevision()
  const backgroundUrl = props.useBackgroundUrl()
  const preference = props.usePreference()
  const appearance = props.useAppearance()
  const pluginUpdates = props.usePluginUpdates()
  const startupPage = preference.startupPage ?? props.getStartupPreference()

  const backgroundImage = useStore((s) => s.backgroundImage)
  const backgroundStyle = useStore((s) => s.backgroundStyle)
  const overlayOpacity = useStore((s) => s.backgroundOverlayOpacity)
  const blurAmount = useStore((s) => s.backgroundBlurAmount)
  const cardStyle = useStore((s) => s.cardStyle)
  const cardOpacity = useStore((s) => s.cardOpacity)
  const dynamicColorEnabled = useStore((s) => s.dynamicColorEnabled)
  const dynamicColorSource = useStore((s) => s.dynamicColorSource)
  const customDynamicColor = useStore((s) => s.customDynamicColor)
  const backgroundPalette = useStore((s) => s.backgroundPalette)
  const backgroundSeedIndex = useStore((s) => s.backgroundSeedIndex)
  const sidebarWidth = useStore((s) => s.sidebarWidth)

  const [defaultSidebarOpen] = useState<boolean>(readInitialSidebarOpen)
  const isDark = appearance.isDark

  // Keyboard shortcut Ctrl/Cmd+B toggles desktop sidebar
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        if (
          typeof window.matchMedia === "function" &&
          !window.matchMedia("(min-width: 768px)").matches
        ) {
          return
        }
        event.preventDefault()
        if (typeof document !== "undefined" && typeof document.querySelector === "function") {
          document.querySelector<HTMLElement>("[data-sidebar=trigger]")?.click()
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const resolveChrome = props.resolveChrome
  const chrome = useMemo(() => {
    // Navigation filters, plugin update counts, and the startup preference live outside uiSnapshot.
    void navRevision
    void startupPage
    void pluginUpdates
    return resolveChrome(location, uiSnapshot, locale)
  }, [locale, location, navRevision, pluginUpdates, resolveChrome, startupPage, uiSnapshot])

  const mainRef = useRef<HTMLElement>(null)
  const headerRef = useRef<HTMLElement>(null)
  const headerScrimRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const [titleDissolve, setTitleDissolve] = useState<{
    readonly current: string
    readonly previous: string | null
    readonly revision: number
  }>(() => ({
    current: chrome.pageTitle,
    previous: null,
    revision: 0,
  }))

  if (titleDissolve.current !== chrome.pageTitle) {
    setTitleDissolve((prev) => ({
      current: chrome.pageTitle,
      previous: prev.current || null,
      revision: prev.revision + 1,
    }))
  }

  useEffect(() => {
    if (titleDissolve.previous === null) return
    const timer = setTimeout(() => {
      setTitleDissolve((prev) => (prev.previous === null ? prev : { ...prev, previous: null }))
    }, 140)
    return () => clearTimeout(timer)
  }, [titleDissolve.previous, titleDissolve.revision])

  const hideChromeShell =
    chrome.fullscreen && (chrome.activePage?.root === true || chrome.activePage?.immersive === true)
  const useLargeMobileTitle =
    !hideChromeShell &&
    !chrome.fullscreen &&
    !chrome.showBack &&
    chrome.activePage?.mobileHeader !== "compact"

  useEffect(() => {
    const titleEl = titleRef.current
    if (!titleEl || typeof titleEl.offsetWidth !== "number") return
    let lastTrim = ""
    const syncTrim = () => {
      const nextTrim = `${-Math.round(titleEl.offsetWidth * 0.385)}px`
      if (nextTrim !== lastTrim) {
        lastTrim = nextTrim
        titleEl.style.setProperty("--title-scale-trim", nextTrim)
      }
    }
    syncTrim()
    if (typeof ResizeObserver !== "function") return
    const observer = new ResizeObserver(syncTrim)
    observer.observe(titleEl)
    return () => observer.disconnect()
  }, [chrome.pageTitle, locale])

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo?.(0, 0)
    }
    if (mainRef.current) {
      mainRef.current.scrollTop = 0
    }
    headerRef.current?.removeAttribute("data-scrolled")
    if (headerScrimRef.current) {
      headerScrimRef.current.style.setProperty("--scrim-opacity", useLargeMobileTitle ? "0" : "1")
    }
  }, [chrome.routeKey, useLargeMobileTitle])

  const performHapticRef = useRef(props.performHaptic)
  useEffect(() => {
    performHapticRef.current = props.performHaptic
  }, [props.performHaptic])

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return
    type ScrollEdge = "top" | "middle" | "bottom"
    let lastEdge: ScrollEdge = "top"
    let lastEdgeHapticAt = 0
    let lastScrolled: boolean | null = null
    let lastScrimOpacity: string | null = null

    const docEl = typeof document !== "undefined" ? document.documentElement : null
    let cachedMaxScroll = docEl ? docEl.scrollHeight - window.innerHeight : 0
    const refreshMaxScroll = () => {
      cachedMaxScroll = docEl ? docEl.scrollHeight - window.innerHeight : 0
    }
    const resizeObserver =
      typeof ResizeObserver === "function" && docEl ? new ResizeObserver(refreshMaxScroll) : null
    if (resizeObserver && docEl) {
      resizeObserver.observe(docEl)
    }

    const syncScroll = () => {
      const y = window.scrollY
      const nextScrolled = useLargeMobileTitle && y > 24
      if (nextScrolled !== lastScrolled) {
        lastScrolled = nextScrolled
        if (nextScrolled) {
          headerRef.current?.setAttribute("data-scrolled", "true")
        } else {
          headerRef.current?.removeAttribute("data-scrolled")
        }
      }

      if (headerScrimRef.current) {
        const nextOpacity = useLargeMobileTitle ? String(Math.min(1, Math.max(0, y / 24))) : "1"
        if (nextOpacity !== lastScrimOpacity) {
          lastScrimOpacity = nextOpacity
          headerScrimRef.current.style.setProperty("--scrim-opacity", nextOpacity)
        }
      }

      const maxScroll = cachedMaxScroll
      if (maxScroll <= 24) {
        lastEdge = "top"
        return
      }
      const edge: ScrollEdge = y <= 1 ? "top" : y >= maxScroll - 1 ? "bottom" : "middle"
      if (edge !== "middle" && lastEdge === "middle") {
        const now = Date.now()
        if (now - lastEdgeHapticAt >= 260) {
          lastEdgeHapticAt = now
          performHapticRef.current("segmentFrequentTick")
        }
      }
      lastEdge = edge
    }
    syncScroll()
    window.addEventListener("scroll", syncScroll, { passive: true })
    window.addEventListener("resize", refreshMaxScroll, { passive: true })
    return () => {
      resizeObserver?.disconnect()
      window.removeEventListener("scroll", syncScroll)
      window.removeEventListener("resize", refreshMaxScroll)
    }
  }, [chrome.routeKey, useLargeMobileTitle])

  const hasBackground = Boolean(backgroundImage || backgroundUrl)
  const activeDynamicSeed = useMemo(() => {
    if (!dynamicColorEnabled) return undefined
    if (dynamicColorSource === "custom" && customDynamicColor) {
      return parseHexToDynamicColorSeed(customDynamicColor) ?? undefined
    }
    if (hasBackground) {
      return backgroundPalette[backgroundSeedIndex] ?? backgroundPalette[0]
    }
    return customDynamicColor
      ? (parseHexToDynamicColorSeed(customDynamicColor) ?? undefined)
      : undefined
  }, [
    dynamicColorEnabled,
    dynamicColorSource,
    customDynamicColor,
    hasBackground,
    backgroundPalette,
    backgroundSeedIndex,
  ])
  const dynamicColorCss = useMemo(
    () => buildDynamicColorCss(activeDynamicSeed),
    [activeDynamicSeed]
  )
  useEffect(() => {
    props.syncThemeColor?.()
    return () => {
      props.syncThemeColor?.()
    }
  }, [props.syncThemeColor, dynamicColorCss])
  const outletTransitionMode = resolvePageOutletTransitionMode({
    fullscreen: chrome.fullscreen,
    hasBackground,
    isGlassCards: cardStyle === "glass",
  })
  const pagePullRefresh = chrome.activePage?.pullRefresh
  const [refreshing, setRefreshing] = useState(false)
  const refreshingRef = useRef(false)
  const refreshTokenRef = useRef(0)

  useEffect(() => {
    refreshTokenRef.current += 1
    refreshingRef.current = false
    setRefreshing(false)
  }, [chrome.routeKey])

  useEffect(() => {
    return () => {
      refreshTokenRef.current += 1
      refreshingRef.current = false
    }
  }, [])

  const handlePageRefresh = useCallback(() => {
    if (!pagePullRefresh || refreshingRef.current) return
    refreshingRef.current = true
    setRefreshing(true)
    const token = ++refreshTokenRef.current
    void (async () => {
      try {
        await pagePullRefresh.onRefresh()
      } catch {
        // The owning page reports refresh errors.
      } finally {
        if (refreshTokenRef.current === token) {
          refreshingRef.current = false
          setRefreshing(false)
        }
      }
    })()
  }, [pagePullRefresh])

  const appName = props.getAppName(locale)
  const bannerNode = renderSlot("shell.banner")
  const activityNode = renderSlot("shell.activity")
  const headerActionsNode = renderSlot("shell.header.actions")
  const headerBelowNode = renderSlot("shell.header.below")
  const sidebarFooterNode = renderSlot("shell.sidebar.footer")
  const dockNode = renderSlot("shell.dock")
  const overlayNode = renderSlot("shell.overlay")

  const nativeAppearance =
    props.supportsNativeChrome && preference.activeTheme
      ? uiSnapshot.themes.find(
          (theme) =>
            preference.activeTheme === `${theme.pluginId}:${theme.id}` ||
            preference.activeTheme === theme.id
        )?.nativeAppearance
      : undefined
  const NativeChrome = nativeAppearance?.chrome
  const backControl = (
    <button
      type="button"
      data-shell-back={chrome.showBack ? "" : undefined}
      aria-hidden={!chrome.showBack}
      tabIndex={chrome.showBack ? 0 : -1}
      onClick={() => {
        if (chrome.showBack) props.handleBack(chrome.activePage)
      }}
      className={cn(
        "absolute top-1/2 -left-1 flex size-8 shrink-0 -translate-y-1/2 items-center justify-center rounded-full md:hidden",
        "text-foreground transition-[opacity,translate,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] active:bg-muted",
        chrome.showBack
          ? "translate-x-0 scale-100 opacity-100"
          : "pointer-events-none -translate-x-2 scale-90 opacity-0"
      )}
      aria-label={t("shell.back")}
    >
      <ArrowLeft className="size-5" />
    </button>
  )
  const showMobileNav = !chrome.fullscreen && chrome.mobileTabs.length > 0
  const showDock = !chrome.fullscreen && dockNode !== null
  useBottomChromeInsets(navRef, dockRef, showMobileNav, showDock)

  const sidebarStyle = useMemo<CSSCustomProperties>(
    () => ({
      "--sidebar-width": `${sidebarWidth}px`,
    }),
    [sidebarWidth]
  )

  const shellBody = (
    <SidebarProvider defaultOpen={defaultSidebarOpen} style={sidebarStyle}>
      {!hideChromeShell && (
        <Sidebar
          collapsible="icon"
          className={cn(
            "group-data-[side=left]:border-r-0 group-data-[side=right]:border-l-0 [&_[data-sidebar=menu-button]]:py-3",
            hasBackground &&
              "[&_[data-slot=sidebar-inner]]:bg-sidebar/70 [&_[data-slot=sidebar-inner]]:backdrop-blur-md"
          )}
        >
          <SidebarResizeHandle
            ariaLabel={t("shell.resizeSidebar")}
            onCommitWidth={actions.setSidebarWidth}
          />
          <SidebarHeader>
            <div className="flex items-center gap-2 px-2 py-3 transition-opacity duration-200 ease-linear group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
              {props.appIconUrl ? (
                <img
                  src={props.appIconUrl}
                  alt=""
                  data-shell-app-icon=""
                  className="size-7 shrink-0 rounded-lg object-cover ring-1 ring-border/60"
                />
              ) : (
                <OrahakoBrandMark
                  data-shell-brand-mark=""
                  themed={Boolean(dynamicColorCss)}
                  className="size-7 shrink-0 text-primary transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
                />
              )}
              <span className="font-semibold group-data-[collapsible=icon]:hidden">{appName}</span>
            </div>
          </SidebarHeader>

          <SidebarContent className="gap-0">
            {chrome.mainGroups.map((group) => (
              <SidebarGroup key={group.group}>
                <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu className="gap-1.5">
                    {group.items.map((item) => {
                      const Icon = item.icon
                      const BadgeComponent = item.badge
                      return (
                        <SidebarMenuItem key={item.id}>
                          <SidebarMenuButton
                            asChild
                            isActive={item.isActive}
                            tooltip={item.title}
                            className="py-3 transition-[transform,colors,opacity] duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:translate-x-1 group-data-[collapsible=icon]:hover:translate-x-0 active:scale-[0.98] data-[active=true]:shadow-sm [&_svg]:transition-transform [&_svg]:duration-200 hover:[&_svg]:scale-110 data-[active=true]:[&_svg]:scale-110"
                          >
                            <a
                              href={item.href}
                              onClick={(event) => {
                                handleSpaClick(event, item.onNavigate)
                              }}
                            >
                              {BadgeComponent ? (
                                <span className="relative inline-flex shrink-0">
                                  <Icon />
                                  <BadgeComponent />
                                </span>
                              ) : (
                                <Icon />
                              )}
                              <span>{item.title}</span>
                            </a>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      )
                    })}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ))}

            {chrome.accountItems.length > 0 && (
              <>
                <SidebarSeparator className="mt-auto" />
                <SidebarGroup>
                  <SidebarGroupContent>
                    <SidebarMenu className="gap-1.5">
                      {chrome.accountItems.map((item) => {
                        const Icon = item.icon
                        const BadgeComponent = item.badge
                        return (
                          <SidebarMenuItem key={item.id}>
                            <SidebarMenuButton
                              asChild
                              isActive={item.isActive}
                              tooltip={item.title}
                              className="py-3 transition-[transform,colors,opacity] duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:translate-x-1 group-data-[collapsible=icon]:hover:translate-x-0 active:scale-[0.98] data-[active=true]:shadow-sm [&_svg]:transition-transform [&_svg]:duration-200 hover:[&_svg]:scale-110 data-[active=true]:[&_svg]:scale-110"
                            >
                              <a
                                href={item.href}
                                onClick={(event) => {
                                  handleSpaClick(event, item.onNavigate)
                                }}
                              >
                                {BadgeComponent ? (
                                  <span className="relative inline-flex shrink-0">
                                    <Icon />
                                    <BadgeComponent />
                                  </span>
                                ) : (
                                  <Icon />
                                )}
                                <span>{item.title}</span>
                              </a>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        )
                      })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              </>
            )}
          </SidebarContent>

          {sidebarFooterNode !== null && <SidebarFooter>{sidebarFooterNode}</SidebarFooter>}
        </Sidebar>
      )}

      <main
        ref={mainRef}
        data-shell-main=""
        className={cn(
          "flex min-w-0 flex-1 flex-col overflow-clip md:h-dvh md:pt-[var(--safe-area-inset-top,env(safe-area-inset-top))] md:pb-[var(--shell-bottom-inset,var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))]",
          hideChromeShell
            ? "h-dvh min-h-0 overflow-hidden pt-[var(--safe-area-inset-top,env(safe-area-inset-top,0px))] pb-[var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px))] md:overflow-hidden"
            : chrome.fullscreen
              ? "h-dvh min-h-0 overflow-hidden pt-[calc(3rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))] pb-[var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px))] md:overflow-hidden"
              : useLargeMobileTitle
                ? "pt-[calc(3.75rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))] pb-[var(--shell-bottom-inset,var(--mobile-bottom-nav-height,calc(4rem+var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))))] md:overflow-x-clip md:overflow-y-auto"
                : "pt-[calc(3rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))] pb-[var(--shell-bottom-inset,var(--mobile-bottom-nav-height,calc(4rem+var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))))] md:overflow-x-clip md:overflow-y-auto"
        )}
      >
        <div
          className="mx-4 mt-4 flex flex-col gap-3 empty:hidden md:mx-6 md:mt-6"
          data-shell-banners=""
        >
          {bannerNode}
        </div>

        {/* One header tree for both breakpoints: fixed top bar on mobile, in-flow on desktop. */}
        {!hideChromeShell && (
          <header
            ref={headerRef}
            data-shell-header=""
            data-mobile-header={useLargeMobileTitle ? "large" : "compact"}
            className={cn(
              "group/header fixed inset-x-0 top-0 z-30 flex w-full items-center justify-between gap-3 px-4",
              "transition-[height] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
              useLargeMobileTitle
                ? "h-[calc(3.75rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))] max-md:data-[scrolled=true]:h-[calc(3rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))]"
                : "h-[calc(3rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))]",
              "pt-[var(--safe-area-inset-top,env(safe-area-inset-top,0px))]",
              "md:sticky md:inset-auto md:top-0 md:z-30 md:h-auto md:backdrop-blur-xl md:backdrop-saturate-150",
              hasBackground ? "md:bg-background/60" : "md:bg-background/80",
              "md:px-6 md:pt-4 md:pb-4"
            )}
          >
            <ProgressiveScrim
              containerRef={headerScrimRef}
              direction="top"
              dataSlot="header"
              hasBackground={hasBackground}
              className={cn(
                "inset-x-0 top-0 md:hidden",
                useLargeMobileTitle ? "-bottom-3" : "-bottom-2"
              )}
            />
            <div className="relative flex min-w-0 flex-1 items-center gap-2 md:gap-3">
              {NativeChrome && chrome.showBack ? (
                <NativeControl
                  component={NativeChrome}
                  kind="back"
                  labels={[t("shell.back")]}
                  selected={0}
                  onSelect={() => props.handleBack(chrome.activePage)}
                  fallback={backControl}
                />
              ) : (
                backControl
              )}
              <div className="hidden items-center gap-1 md:flex">
                <SidebarTrigger
                  aria-label={t("shell.toggleSidebar")}
                  title={t("shell.toggleSidebar")}
                />
                {chrome.showDesktopBack && (
                  <Button
                    type="button"
                    data-shell-desktop-back=""
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => props.handleBack(chrome.activePage)}
                    aria-label={t("shell.back")}
                    title={t("shell.back")}
                  >
                    <ArrowLeft className="size-4" />
                  </Button>
                )}
              </div>
              <div
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2 transition-[translate] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] md:translate-x-0 md:gap-3",
                  chrome.showBack ? "translate-x-9 pr-9 md:pr-0" : "translate-x-0"
                )}
              >
                <h1
                  ref={titleRef}
                  className={cn(
                    "relative min-w-0 origin-left text-[26px] leading-tight font-bold tracking-tight transition-[scale,margin-right] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] md:mr-0 md:scale-100 md:text-lg md:font-semibold md:tracking-normal",
                    useLargeMobileTitle
                      ? "mr-0 scale-100 group-data-[scrolled=true]/header:mr-[var(--title-scale-trim,0px)] group-data-[scrolled=true]/header:scale-[0.615]"
                      : "mr-[var(--title-scale-trim,0px)] scale-[0.615]"
                  )}
                >
                  {titleDissolve.previous && (
                    <span
                      key={`out-${titleDissolve.revision}`}
                      aria-hidden="true"
                      data-shell-header-title="out"
                      className="pointer-events-none absolute top-0 left-0 max-w-full truncate select-none"
                    >
                      {titleDissolve.previous}
                    </span>
                  )}
                  <span
                    key={`in-${titleDissolve.revision}`}
                    data-shell-header-title={titleDissolve.revision > 0 ? "in" : undefined}
                    className="block truncate"
                  >
                    {chrome.pageTitle}
                  </span>
                </h1>
                {!chrome.fullscreen && (
                  <DesktopPluginTabs tabs={chrome.pluginTabs} ariaLabel={t("shell.pluginNav")} />
                )}
                {activityNode}
              </div>
            </div>
            <div className="relative z-10 flex shrink-0 items-center gap-1 md:gap-2">
              {headerActionsNode}
              {NativeChrome && chrome.showBack && (
                <div className="size-9 md:hidden">
                  <NativeControl
                    component={NativeChrome}
                    kind="menu"
                    labels={[t("shell.settings"), t("shell.toggleTheme")]}
                    selected={0}
                    onSelect={(i) =>
                      i === 0
                        ? props.navigateToSettings()
                        : props.setColorMode(isDark ? "light" : "dark")
                    }
                    fallback={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("shell.settings")}
                        onClick={() => props.navigateToSettings()}
                      >
                        <Settings className="size-5" />
                      </Button>
                    }
                  />
                </div>
              )}
              {pagePullRefresh && (
                <div
                  data-shell-refresh-slot={pagePullRefresh.gesture === false ? "all" : "desktop"}
                  className={
                    pagePullRefresh.gesture === false
                      ? "flex items-center"
                      : "hidden items-center md:flex"
                  }
                >
                  <Button
                    type="button"
                    data-shell-refresh=""
                    data-shell-refreshing={refreshing ? "" : undefined}
                    variant="ghost"
                    size="icon-sm"
                    disabled={refreshing}
                    onClick={handlePageRefresh}
                    aria-label={t("shell.refresh")}
                    title={t("shell.refresh")}
                  >
                    <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
                  </Button>
                </div>
              )}
              <div className="hidden items-center md:flex">
                <Button
                  type="button"
                  data-shell-theme-toggle=""
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => props.setColorMode(isDark ? "light" : "dark")}
                  aria-label={t("shell.toggleTheme")}
                >
                  {isDark ? <Moon className="size-4" /> : <Sun className="size-4" />}
                </Button>
              </div>
              <div className="hidden items-center md:flex">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  asChild
                  aria-label={t("shell.settings")}
                >
                  <a
                    href={props.settingsHref}
                    onClick={(event) => handleSpaClick(event, props.navigateToSettings)}
                  >
                    <Settings className="size-4" />
                  </a>
                </Button>
              </div>
            </div>
            {headerBelowNode}
          </header>
        )}

        <div
          key={chrome.routeKey}
          data-shell-page-outlet=""
          data-shell-transition={outletTransitionMode === "none" ? undefined : outletTransitionMode}
          className={cn(
            "flex flex-1 flex-col",
            chrome.fullscreen
              ? "min-h-0 overflow-hidden"
              : useLargeMobileTitle
                ? "px-4 pt-2 pb-6 md:p-8"
                : "p-4 md:p-8"
          )}
        >
          {props.children}
        </div>
      </main>

      {showDock && (
        <div
          ref={dockRef}
          data-shell-dock=""
          className={cn(
            "pointer-events-none fixed inset-x-0 z-40 flex flex-col md:bottom-0 [&>*]:pointer-events-auto",
            showMobileNav
              ? "bottom-[var(--mobile-bottom-nav-height,calc(4rem+var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px))))]"
              : "bottom-0"
          )}
        >
          {dockNode}
        </div>
      )}

      {showMobileNav && (
        <MobileBottomNav
          nativeAppearance={nativeAppearance}
          navRef={navRef}
          tabs={chrome.mobileTabs}
          hasBackground={hasBackground}
          ariaLabel={t("shell.primaryNav")}
        />
      )}
    </SidebarProvider>
  )

  return (
    <BackLayerProvider registerBackHandler={props.registerBackHandler}>
      <HapticsProvider perform={props.performHaptic}>
        <ImageSaveProvider saveImage={props.saveImage} fetchImage={props.fetchImage}>
          <TooltipProvider>
            <style data-shell-page-transition="">{PAGE_TRANSITION_STYLE}</style>
            {dynamicColorCss && <style data-shell-dynamic-color="">{dynamicColorCss}</style>}
            <BackgroundLayer
              backgroundUrl={backgroundUrl}
              hasBackground={hasBackground}
              backgroundStyle={backgroundStyle}
              overlayOpacity={overlayOpacity}
              blurAmount={blurAmount}
              cardStyle={cardStyle}
              cardOpacity={cardOpacity}
            />
            {renderSlotChain("shell.gate", shellBody)}
            {overlayNode}
            <Toaster theme={isDark ? "dark" : "light"} />
          </TooltipProvider>
        </ImageSaveProvider>
      </HapticsProvider>
    </BackLayerProvider>
  )
}
