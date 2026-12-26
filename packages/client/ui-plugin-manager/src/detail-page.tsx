import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  MessageSquare,
  Package,
  Power,
  Puzzle,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react"
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import semver from "semver"
import { toast } from "sonner"
import {
  evaluatePluginCompatibility,
  listCompatibleReleases,
  loadCachedPluginMarket,
  loadCachedPluginMarketStats,
  loadPluginMarket,
  loadPluginMarketStats,
  type DerivedComponentProps,
  type InstalledPluginSummary,
  type MarketplacePlugin,
  type MarketplacePluginStats,
  type MarketplaceRelease,
  type ObservableSource,
  type PluginDetailFooterSlotOwner,
  type PluginEnvironmentSnapshot,
  type PluginFormFactor,
  type PluginLocale,
  type PluginHostPreferenceSnapshot,
  type PluginManagerState,
  type PluginManifest,
  type PluginMarketResult,
  type PluginPlatform,
  type PluginUIServiceSnapshot,
  type RouteLocation,
  type SlotComponent,
  type TranslationKeyOf,
} from "@orahako/sdk"
import {
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  GroupedList,
  markdownComponents,
  SettingsSection,
  Skeleton,
  Spinner,
  useIsMobile,
} from "@orahako/ui-primitives"
import { pluginCategory, resolveCategoryIconName, resolvePluginCategories } from "./categories"
import type { PluginManagerActivitySnapshot } from "./controller"
import type { PluginsDictionary } from "./dictionary"
import { formatDownloadCount } from "./market-helpers"
import { PluginIcon } from "./market-section"
import { loadPluginReadme, resolveSafeMarkdownUrl, type ReadmeLoadResult } from "./readme"
import {
  confirmExclusiveFormFactor,
  exclusiveFormFactor,
  formatIncompatibilityReason,
  InstallConfirmDialog,
  renderPluginAppearanceAction,
  useConfirmationDialog,
  WithdrawnNotice,
} from "./shared"
import type { PLUGIN_DETAIL_PAGE_CHILDREN } from "./slots-declare"

export interface PluginDetailPageInject {
  readonly enableMarket?: () => void
  readonly launchAction: (location: RouteLocation) => (() => void) | undefined
  readonly enablePlugin: (id: string) => Promise<void>
  readonly disablePlugin: (id: string) => void
  readonly isProtected: (id: string) => boolean
  readonly runAction: (id: string, task: () => Promise<unknown>) => Promise<boolean>
  readonly uninstallPlugin: (id: string) => Promise<void>
  readonly installFromUrl: (
    url: string,
    sha256: string,
    expected: { id: string; version: string; label?: string }
  ) => Promise<PluginManifest>
  readonly getMarketUrl: () => string | undefined
  readonly getAppVersion: () => string
  readonly getNativeCapabilities: () => readonly string[]
  readonly getLoadErrors: () => ReadonlyMap<string, string>
  readonly getPlatform: () => PluginPlatform
  readonly confirmUninstall?: (message: string) => boolean
  readonly getActiveShell?: () => string | undefined
  readonly setActiveShell?: (shellId: string | undefined) => void
  readonly getDefaultShell?: () => string | undefined
  readonly getActiveTheme?: () => string | undefined
  readonly setActiveTheme?: (themeId: string | undefined) => void
  readonly openThemeSettings?: () => void
  readonly markSessionInstalled?: (id: string) => void
  readonly clearSessionInstalled?: (id?: string) => void
  readonly hasService?: (name: string) => boolean
  readonly openPluginDetail: (id: string) => void
  readonly navigateBack: () => void
  readonly hooks: {
    readonly location: ObservableSource<RouteLocation>
    readonly states: ObservableSource<readonly PluginManagerState[]>
    readonly ui: ObservableSource<PluginUIServiceSnapshot>
    readonly environment: ObservableSource<PluginEnvironmentSnapshot>
    readonly preference: ObservableSource<PluginHostPreferenceSnapshot>
    readonly installing: ObservableSource<readonly string[]>
    readonly activity: ObservableSource<PluginManagerActivitySnapshot>
  }
}

export type PluginDetailPageProps = DerivedComponentProps<
  Record<string, never>,
  PluginsDictionary,
  typeof PLUGIN_DETAIL_PAGE_CHILDREN,
  undefined,
  PluginDetailPageInject
>

const DEFAULT_VISIBLE_VERSIONS = 3
const README_COLLAPSED_MAX_HEIGHT = 256
const LazyMarkdown = lazy(() => import("react-markdown"))

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toISOString().slice(0, 10)
}

type TranslateFn = (
  key: TranslationKeyOf<PluginsDictionary>,
  params?: Record<string, string | number>
) => string

export interface PluginDetailContentProps {
  readonly enableMarket?: () => void
  readonly launchPlugin?: () => void
  readonly pluginId: string
  readonly inDialog?: boolean
  readonly market?: PluginMarketResult
  readonly marketStats?: Readonly<Record<string, MarketplacePluginStats>>
  readonly marketUrl?: string
  readonly t: TranslateFn
  readonly locale: PluginLocale
  readonly states: readonly PluginManagerState[]
  readonly packages: readonly InstalledPluginSummary[]
  readonly installing: readonly string[]
  readonly busyId: string | null
  readonly appVersion: string
  readonly platform: PluginPlatform
  readonly nativeCapabilities: readonly string[]
  readonly environment?: PluginEnvironmentSnapshot
  readonly hasService?: (name: string) => boolean
  readonly loadErrors: ReadonlyMap<string, string>
  readonly enablePlugin: (id: string) => Promise<void>
  readonly disablePlugin: (id: string) => void
  readonly isProtected: (id: string) => boolean
  readonly runAction: (id: string, task: () => Promise<unknown>) => Promise<boolean>
  readonly uninstallPlugin: (id: string) => Promise<void>
  readonly installFromUrl: (
    url: string,
    sha256: string,
    expected: { id: string; version: string; label?: string }
  ) => Promise<PluginManifest>
  readonly confirmUninstall?: (message: string) => boolean
  readonly renderAppearanceAction?: (
    pluginId: string,
    status: string,
    pluginName: string,
    formFactors?: readonly PluginFormFactor[]
  ) => ReactNode
  readonly onInstalled?: (pluginId: string) => void
  readonly onUninstalled?: (pluginId: string) => void
  readonly openPluginDetail: (id: string) => void
  readonly navigateBack: () => void
  readonly renderDetailFooter?: (owner: PluginDetailFooterSlotOwner) => ReactNode
}

export function PluginDetailContent(props: PluginDetailContentProps) {
  const {
    pluginId,
    inDialog = false,
    market: initialMarket,
    marketStats: initialMarketStats,
    marketUrl,
    t,
    locale,
    states,
    packages,
    installing,
    busyId,
    appVersion,
    platform,
    nativeCapabilities,
    environment,
    hasService,
    loadErrors,
    enablePlugin,
    disablePlugin,
    isProtected,
    runAction,
    uninstallPlugin,
    installFromUrl,
    confirmUninstall,
    renderAppearanceAction,
    onInstalled,
    onUninstalled,
    openPluginDetail,
    navigateBack,
    renderDetailFooter,
  } = props

  const [fetchedMarket, setFetchedMarket] = useState<PluginMarketResult | undefined>(() =>
    !initialMarket && marketUrl ? loadCachedPluginMarket(marketUrl) : undefined
  )
  const [fetchedStats, setFetchedStats] = useState<
    Readonly<Record<string, MarketplacePluginStats>> | undefined
  >(() =>
    !initialMarketStats && marketUrl ? loadCachedPluginMarketStats(marketUrl)?.plugins : undefined
  )
  const market = initialMarket ?? fetchedMarket
  const marketStats = initialMarketStats ?? fetchedStats
  const [loadingMarket, setLoadingMarket] = useState(() => Boolean(marketUrl && !market))
  const [pendingRelease, setPendingRelease] = useState<{
    plugin: MarketplacePlugin
    release: MarketplaceRelease
    mode: "install" | "update" | "switch"
  } | null>(null)
  const [activeVersionTarget, setActiveVersionTarget] = useState<string | null>(null)
  const [expandedVersionsFor, setExpandedVersionsFor] = useState<string | null>(null)
  const [expandedReadmeFor, setExpandedReadmeFor] = useState<string | null>(null)
  const [readmeOverflowed, setReadmeOverflowed] = useState(false)
  const { confirm: confirmWithDialog, dialog: confirmationDialog } = useConfirmationDialog(t)
  const confirmPrompt = (message: string): Promise<boolean> =>
    confirmUninstall ? Promise.resolve(confirmUninstall(message)) : confirmWithDialog(message)
  const readmeContentRef = useRef<HTMLDivElement | null>(null)
  const versionsExpanded = expandedVersionsFor === pluginId
  const readmeExpanded = expandedReadmeFor === pluginId

  const isMobile = useIsMobile()
  const currentFormFactor: PluginFormFactor = isMobile ? "mobile" : "desktop"
  const locked = busyId !== null || installing.length > 0

  useEffect(() => {
    if (initialMarket || !marketUrl) {
      setLoadingMarket(false)
      return
    }
    let cancelled = false
    setLoadingMarket(true)
    void loadPluginMarket(marketUrl)
      .then((result) => {
        if (!cancelled) setFetchedMarket(result)
      })
      .catch(() => {
        // Keep cached market index if available; installed metadata still renders offline.
      })
      .finally(() => {
        if (!cancelled) setLoadingMarket(false)
      })
    return () => {
      cancelled = true
    }
  }, [initialMarket, marketUrl])

  useEffect(() => {
    if (initialMarketStats || !marketUrl) return
    let cancelled = false
    void loadPluginMarketStats(marketUrl).then((statsIndex) => {
      if (!cancelled && statsIndex) setFetchedStats(statsIndex.plugins)
    })
    return () => {
      cancelled = true
    }
  }, [initialMarketStats, marketUrl])

  const stateEntry = states.find((entry) => entry.manifest.id === pluginId)
  const packageEntry = packages.find((entry) => entry.manifest.id === pluginId)
  const installedManifest = stateEntry?.manifest ?? packageEntry?.manifest
  const marketPlugin = market?.index.plugins.find((entry) => entry.id === pluginId)
  const compatibleReleases = marketPlugin
    ? listCompatibleReleases(marketPlugin, appVersion, platform, nativeCapabilities)
    : []
  const latestRelease = compatibleReleases[0]

  const isInstalled = Boolean(installedManifest)
  const installedVersion = installedManifest?.version
  const source: "builtin" | "external" | undefined = installedManifest
    ? (stateEntry?.source ?? (packageEntry ? "external" : "builtin"))
    : undefined
  const status =
    stateEntry?.status ??
    (packageEntry ? (loadErrors.has(pluginId) ? "failed" : "disabled") : undefined)
  const error = stateEntry?.error ?? loadErrors.get(pluginId)
  const protectedPlugin = pluginId ? isProtected(pluginId) : false

  const displayName = marketPlugin?.name ?? installedManifest?.name ?? pluginId
  const displayDescription = marketPlugin?.summary ?? installedManifest?.description
  const displayAuthor = marketPlugin?.author ?? installedManifest?.author
  const displayHomepage = marketPlugin?.homepage ?? installedManifest?.homepage
  const repositorySlug = marketPlugin?.repository
  const displaySourceUrl =
    displayHomepage ?? (repositorySlug ? `https://github.com/${repositorySlug}` : undefined)
  const issuesUrl = repositorySlug ? `https://github.com/${repositorySlug}/issues` : undefined

  const [readmeResult, setReadmeResult] = useState<ReadmeLoadResult | null>(null)

  useEffect(() => {
    if (!displayHomepage && !repositorySlug) {
      setReadmeResult(null)
      return
    }
    let cancelled = false
    setReadmeResult(null)
    void loadPluginReadme({
      homepage: displayHomepage,
      repository: repositorySlug,
    })
      .then((result) => {
        if (!cancelled) setReadmeResult(result)
      })
      .catch(() => {
        if (!cancelled) setReadmeResult(null)
      })
    return () => {
      cancelled = true
    }
  }, [pluginId, displayHomepage, repositorySlug])

  useEffect(() => {
    if (!readmeResult) {
      setReadmeOverflowed(false)
      return
    }
    const el = readmeContentRef.current
    if (!el) return
    const measure = () => {
      setReadmeOverflowed(el.scrollHeight > README_COLLAPSED_MAX_HEIGHT + 16)
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => {
      observer.disconnect()
    }
  }, [readmeResult])

  const detailMarkdownComponents = useMemo(() => {
    if (!readmeResult) return markdownComponents
    return {
      ...markdownComponents,
      a: ({ children, href }: { children?: ReactNode; href?: string }) => {
        const safeHref = resolveSafeMarkdownUrl(href, readmeResult.linkBaseUrl, "link")
        if (!safeHref) return <span className="text-foreground">{children}</span>
        return (
          <a
            href={safeHref}
            className="wrap-anywhere text-primary underline underline-offset-2"
            target="_blank"
            rel="noopener noreferrer"
          >
            {children}
          </a>
        )
      },
      img: ({ src, alt }: { src?: string | Blob; alt?: string }) => {
        const safeSrc =
          typeof src === "string"
            ? resolveSafeMarkdownUrl(src, readmeResult.assetBaseUrl, "image")
            : undefined
        if (!safeSrc) return null
        return (
          // eslint-disable-next-line @next/next/no-img-element -- external README images cannot use next/image
          <img
            src={safeSrc}
            alt={alt ?? ""}
            loading="lazy"
            className="my-2 max-h-72 max-w-full rounded-xl border border-border/50 object-contain"
          />
        )
      },
    }
  }, [readmeResult])
  const displayHosts =
    installedManifest?.hosts && installedManifest.hosts.length > 0
      ? installedManifest.hosts
      : (latestRelease?.hosts ?? [])
  const displayCustomHosts = installedManifest?.customHosts ?? latestRelease?.customHosts ?? false
  const displayBlobQuotaMB = installedManifest?.blobQuotaMB ?? latestRelease?.blobQuotaMB
  const displayFormFactors = installedManifest?.formFactors ?? latestRelease?.formFactors
  const exclusive = exclusiveFormFactor(displayFormFactors)

  const askConfirmFormFactor = (
    name: string,
    formFactors?: readonly PluginFormFactor[]
  ): Promise<boolean> =>
    confirmExclusiveFormFactor({
      name,
      formFactors,
      currentFormFactor,
      t,
      confirmPrompt,
    })

  async function executeInstall(
    plugin: MarketplacePlugin,
    release: MarketplaceRelease,
    mode: "install" | "update" | "switch"
  ): Promise<void> {
    if (!marketUrl) return
    setActiveVersionTarget(release.version)
    try {
      await runAction(plugin.id, async () => {
        await installFromUrl(new URL(release.zipUrl, marketUrl).toString(), release.sha256, {
          id: plugin.id,
          version: release.version,
          label: plugin.name,
        })
        onInstalled?.(plugin.id)
        if (mode === "switch") {
          toast.success(t("detailSwitchedSuccess", { name: plugin.name, version: release.version }))
        } else {
          toast.success(t("installedSuccess", { name: plugin.name }))
        }
      })
    } finally {
      setActiveVersionTarget(null)
    }
  }

  async function requestInstall(
    plugin: MarketplacePlugin,
    release: MarketplaceRelease,
    mode: "install" | "update" | "switch"
  ): Promise<void> {
    if (plugin.withdrawn) return
    if (!(await askConfirmFormFactor(plugin.name, release.formFactors))) return
    const hasDeclaredHosts = Boolean(release.hosts && release.hosts.length > 0)
    const hasMissingNativeCapabilities = (release.nativeCapabilities ?? []).some(
      (capability) => !nativeCapabilities.includes(capability)
    )
    if (
      hasDeclaredHosts ||
      Boolean(release.customHosts) ||
      Boolean(release.blobQuotaMB) ||
      hasMissingNativeCapabilities ||
      plugin.trust === "unreviewed"
    ) {
      setPendingRelease({ plugin, release, mode })
      return
    }
    await executeInstall(plugin, release, mode)
  }

  async function confirmPendingRelease(): Promise<void> {
    const pending = pendingRelease
    if (!pending) return
    setPendingRelease(null)
    await executeInstall(pending.plugin, pending.release, pending.mode)
  }

  async function handleUninstall(): Promise<void> {
    if (!installedManifest) return
    const accepted = await confirmPrompt(t("uninstallConfirm", { name: displayName }))
    if (!accepted) return
    const succeeded = await runAction(installedManifest.id, () =>
      uninstallPlugin(installedManifest.id)
    )
    if (!succeeded) return
    onUninstalled?.(installedManifest.id)
    navigateBack()
  }

  if (!pluginId || (!installedManifest && !marketPlugin)) {
    if (loadingMarket) {
      return <Skeleton className="h-44 w-full" />
    }
    const enableMarket = pluginId ? props.enableMarket : undefined
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Puzzle />
          </EmptyMedia>
          <EmptyTitle>{t(enableMarket ? "detailMarketOff" : "detailNotFound")}</EmptyTitle>
          <EmptyDescription>
            {t(enableMarket ? "settings.enableMarketDesc" : "detailNotFoundDesc")}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {enableMarket && <Button onClick={enableMarket}>{t("settings.enableMarket")}</Button>}
          <Button variant="outline" onClick={navigateBack}>
            {t("detailBackToPlugins")}
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  const inactiveScopePluginIds = new Set(environment?.inactiveScopePluginIds ?? [])
  const installedPluginVersions = new Map<string, string>()
  for (const state of states) {
    if (inactiveScopePluginIds.has(state.manifest.id)) {
      continue
    }
    installedPluginVersions.set(state.manifest.id, state.manifest.version)
  }
  for (const pkg of packages) {
    if (inactiveScopePluginIds.has(pkg.manifest.id)) {
      continue
    }
    if (!installedPluginVersions.has(pkg.manifest.id)) {
      installedPluginVersions.set(pkg.manifest.id, pkg.manifest.version)
    }
  }

  const compatibilityTarget = installedManifest
    ? {
        id: installedManifest.id,
        kind: installedManifest.kind,
        nativeCapabilities: installedManifest.nativeCapabilities,
        scopes: installedManifest.scopes,
        requires: installedManifest.requires,
        inject: installedManifest.inject,
        providerIndependent:
          installedManifest.providerIndependent || installedManifest.kind !== "feature",
      }
    : latestRelease
      ? {
          id: pluginId,
          scopes: latestRelease.scopes,
          requires: latestRelease.requires,
          inject: latestRelease.inject,
        }
      : null

  const compatibility =
    compatibilityTarget && environment
      ? evaluatePluginCompatibility(compatibilityTarget, {
          platform,
          nativeCapabilities,
          scopeId: environment.scopeId,
          ...(installedManifest ? { supportedPlugins: environment.supportedPlugins } : {}),
          installedPlugins: installedPluginVersions,
          hasService,
        })
      : { compatible: true }
  const isIncompatible = !compatibility.compatible

  const isPluginBusy = installing.includes(pluginId) || busyId === pluginId
  const withdrawn = marketPlugin?.withdrawn
  const hasLatestUpdate = Boolean(
    installedVersion &&
    latestRelease &&
    !withdrawn &&
    semver.gt(latestRelease.version, installedVersion)
  )
  const canToggle = Boolean(
    isInstalled && !protectedPlugin && !installedManifest?.required && status !== undefined
  )
  const canUninstall = Boolean(source === "external" && !protectedPlugin)
  const isEnabled = status === "active" || status === "starting" || status === "waiting"
  const appearanceAction =
    isInstalled && !hasLatestUpdate && status && renderAppearanceAction
      ? renderAppearanceAction(pluginId, status, displayName, displayFormFactors)
      : null

  const requiresEntries = Object.entries(
    installedManifest?.requires ?? latestRelease?.requires ?? {}
  )
  const declaredCapabilities =
    installedManifest?.nativeCapabilities ?? latestRelease?.nativeCapabilities ?? []
  const missingCapabilities = declaredCapabilities.filter(
    (capability) => !nativeCapabilities.includes(capability)
  )
  const minAppVersion = installedManifest?.minAppVersion ?? latestRelease?.minAppVersion
  const platforms = latestRelease?.platforms ?? []

  const categories = resolvePluginCategories(market?.index.categories)
  const category = pluginCategory(
    marketPlugin ??
      installedManifest ?? {
        kind: "feature",
      },
    categories
  )

  const summaryContent = (
    <div className={inDialog ? "flex flex-col gap-4" : "flex flex-col gap-4 px-1 pt-1"}>
      <div className="flex items-start gap-3.5">
        <PluginIcon
          icon={marketPlugin?.icon}
          category={category}
          iconName={resolveCategoryIconName(category, categories)}
          size="lg"
        />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="text-lg leading-snug font-semibold text-foreground">{displayName}</h2>
            {marketPlugin?.trust === "unreviewed" && (
              <Badge
                variant="outline"
                data-plugin-trust="unreviewed"
                className="h-5 border-amber-500/35 bg-amber-500/12 px-1.5 text-[10px] font-medium text-amber-700 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300"
              >
                {t("unreviewedBadge")}
              </Badge>
            )}
            {withdrawn && (
              <Badge
                variant="outline"
                data-plugin-withdrawn={pluginId}
                className="h-5 border-destructive/35 bg-destructive/10 px-1.5 text-[10px] font-medium text-destructive"
              >
                {t("withdrawnBadge")}
              </Badge>
            )}
            {isIncompatible && (
              <Badge
                variant="outline"
                data-plugin-incompatible={pluginId}
                className="h-5 border-border/80 bg-muted/60 px-1.5 text-[10px] font-normal text-muted-foreground"
              >
                {t("incompatibleBadge")}
              </Badge>
            )}
            {source === "builtin" && (
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                {t("builtin")}
              </Badge>
            )}
            {exclusive && (
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                {t(exclusive === "desktop" ? "desktopOnly" : "mobileOnly")}
              </Badge>
            )}
          </div>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            {pluginId}
            {installedVersion ? ` · v${installedVersion}` : ""}
          </p>
        </div>
      </div>

      {displayDescription && (
        <p className="text-sm leading-relaxed text-muted-foreground">{displayDescription}</p>
      )}

      {marketPlugin?.trust === "unreviewed" && (
        <div
          data-detail-unreviewed-warning
          className="flex items-start gap-2 rounded-xl bg-amber-500/12 px-3 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
        >
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{t("unreviewedWarning")}</span>
        </div>
      )}

      {withdrawn && (
        <WithdrawnNotice
          withdrawn={withdrawn}
          message={t(isInstalled ? "withdrawnInstalledNotice" : "withdrawnReasonPrefix", {
            reason: withdrawn.reason,
          })}
          t={t}
          dataAttr={{ "data-detail-withdrawn-notice": true }}
        />
      )}

      {isIncompatible && (
        <p
          data-detail-incompatible-notice=""
          className="rounded-xl bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
        >
          {formatIncompatibilityReason(compatibility.reason, t)}
        </p>
      )}

      {error && (
        <p className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {withdrawn && !isInstalled && (
          <Button size="sm" disabled>
            {t("install")}
          </Button>
        )}
        {withdrawn?.replacedBy && (
          <Button
            size="sm"
            variant="outline"
            data-plugin-replacement={withdrawn.replacedBy}
            onClick={() => openPluginDetail(withdrawn.replacedBy!)}
          >
            {t("viewReplacement")}
            <ArrowRight data-icon="inline-end" className="size-3.5" />
          </Button>
        )}
        {!withdrawn && marketPlugin && latestRelease && (!isInstalled || hasLatestUpdate) && (
          <Button
            size="sm"
            disabled={locked || isIncompatible}
            onClick={() =>
              void requestInstall(
                marketPlugin,
                latestRelease,
                hasLatestUpdate ? "update" : "install"
              )
            }
          >
            {isPluginBusy && <Spinner data-icon="inline-start" />}
            {t(
              isPluginBusy
                ? hasLatestUpdate
                  ? "updating"
                  : "installing"
                : hasLatestUpdate
                  ? "update"
                  : "install"
            )}
          </Button>
        )}
        {status === "active" && props.launchPlugin && (
          <Button size="sm" onClick={props.launchPlugin}>
            {t("openPlugin")}
            <ArrowRight data-icon="inline-end" className="size-3.5" />
          </Button>
        )}
        {appearanceAction}
        {canToggle && (
          <Button
            size="sm"
            variant={isEnabled ? "outline" : "default"}
            disabled={locked || (!isEnabled && isIncompatible)}
            data-plugin-detail-toggle={pluginId}
            onClick={() => {
              if (isEnabled) {
                disablePlugin(pluginId)
              } else {
                void runAction(pluginId, () => enablePlugin(pluginId))
              }
            }}
          >
            {isPluginBusy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Power data-icon="inline-start" className="size-3.5" />
            )}
            {t(isEnabled ? "disable" : "enable")}
          </Button>
        )}
        {displaySourceUrl && (
          <Button asChild size="sm" variant="outline">
            <a href={displaySourceUrl} target="_blank" rel="noreferrer">
              <ExternalLink data-icon="inline-start" className="size-3.5" />
              {t("detailSource")}
            </a>
          </Button>
        )}
        {issuesUrl && (
          <Button asChild size="sm" variant="outline">
            <a
              href={issuesUrl}
              target="_blank"
              rel="noreferrer"
              data-plugin-detail-issues={repositorySlug}
            >
              <MessageSquare data-icon="inline-start" className="size-3.5" />
              {t("detailReportIssue")}
            </a>
          </Button>
        )}
        {canUninstall && (
          <Button
            size="sm"
            variant="outline"
            disabled={locked}
            className="text-destructive hover:text-destructive"
            onClick={() => void handleUninstall()}
          >
            <Trash2 data-icon="inline-start" className="size-3.5" />
            {t("uninstall")}
          </Button>
        )}
      </div>
    </div>
  )

  return (
    <div className={inDialog ? "flex flex-col gap-5" : "flex flex-col gap-6"}>
      {summaryContent}

      {readmeResult && (
        <SettingsSection title={t("detailSectionReadme")}>
          <div
            data-detail-readme=""
            data-detail-readme-expanded={readmeExpanded ? "true" : "false"}
            className="overflow-hidden rounded-2xl bg-card"
          >
            <div
              className="relative overflow-hidden transition-[max-height] duration-200"
              style={
                !readmeExpanded && readmeOverflowed
                  ? { maxHeight: `${README_COLLAPSED_MAX_HEIGHT}px` }
                  : undefined
              }
            >
              <div ref={readmeContentRef} className="space-y-2 px-4 py-3.5 text-sm">
                <Suspense fallback={null}>
                  <LazyMarkdown components={detailMarkdownComponents}>
                    {readmeResult.markdown}
                  </LazyMarkdown>
                </Suspense>
              </div>
              {!readmeExpanded && readmeOverflowed && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-card via-card/85 to-transparent"
                />
              )}
            </div>
            {readmeOverflowed && (
              <button
                type="button"
                data-detail-readme-toggle=""
                onClick={() => setExpandedReadmeFor(readmeExpanded ? null : pluginId)}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 border-t border-border/50 px-4 py-2.5 text-xs font-medium text-primary transition-colors active:bg-muted/60"
              >
                {readmeExpanded ? t("detailCollapseReadme") : t("detailExpandReadme")}
                {readmeExpanded ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
              </button>
            )}
          </div>
        </SettingsSection>
      )}

      {(displayHosts.length > 0 || displayCustomHosts) && (
        <SettingsSection title={t("detailSectionHosts")}>
          {displayHosts.length > 0 && (
            <GroupedList inset="edge">
              {displayHosts.map((host) => (
                <div key={host} className="flex items-center gap-2.5 px-4 py-3">
                  <Globe className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate font-mono text-xs text-foreground">{host}</span>
                </div>
              ))}
            </GroupedList>
          )}
          {displayCustomHosts && (
            <div
              data-detail-custom-hosts=""
              className="flex items-start gap-2.5 rounded-2xl bg-primary/10 px-4 py-3 dark:bg-primary/14"
            >
              <Server className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-medium text-foreground">{t("customHostsLabel")}</div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("customHostsHint")}
                </p>
              </div>
            </div>
          )}
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            {t("installDialogHostsNote")}
          </p>
        </SettingsSection>
      )}

      {displayBlobQuotaMB !== undefined && (
        <SettingsSection title={t("detailSectionBlobQuota")}>
          <GroupedList inset="edge">
            <div
              data-detail-blob-quota={displayBlobQuotaMB}
              className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
            >
              <span className="text-muted-foreground">{t("blobQuotaLabel")}</span>
              <span className="font-medium text-foreground">
                {t("blobQuotaValue", { mb: displayBlobQuotaMB })}
              </span>
            </div>
          </GroupedList>
        </SettingsSection>
      )}

      {marketPlugin && compatibleReleases.length > 0 && (
        <SettingsSection title={t("detailSectionVersions")}>
          <GroupedList inset="edge">
            {(versionsExpanded
              ? compatibleReleases
              : compatibleReleases.slice(0, DEFAULT_VISIBLE_VERSIONS)
            ).map((release, index) => {
              const isCurrent = installedVersion === release.version
              const isLatest = index === 0
              const releaseHosts =
                release.hosts && release.hosts.length > 0
                  ? release.hosts
                  : isCurrent
                    ? installedManifest?.hosts
                    : undefined
              const releaseCustomHosts =
                release.customHosts ?? (isCurrent ? installedManifest?.customHosts : undefined)
              const releaseBlobQuotaMB =
                release.blobQuotaMB ?? (isCurrent ? installedManifest?.blobQuotaMB : undefined)
              const mode: "install" | "update" | "switch" = !installedVersion
                ? "install"
                : semver.gt(release.version, installedVersion)
                  ? "update"
                  : "switch"
              const isThisBusy = isPluginBusy && activeVersionTarget === release.version
              return (
                <div
                  key={release.version}
                  data-plugin-version={release.version}
                  className="flex items-start justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-medium text-foreground">
                        v{release.version}
                      </span>
                      {isCurrent && (
                        <Badge variant="default" className="h-5 px-1.5 text-[10px]">
                          {t("detailVersionCurrent")}
                        </Badge>
                      )}
                      {isLatest && (
                        <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                          {t("detailVersionLatest")}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      {formatDate(release.publishedAt)} · {formatBytes(release.size)}
                    </p>
                    {release.changelog && (
                      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                        {release.changelog}
                      </p>
                    )}
                    {((releaseHosts && releaseHosts.length > 0) ||
                      releaseCustomHosts ||
                      releaseBlobQuotaMB !== undefined) && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {releaseHosts?.map((host) => (
                          <span
                            key={host}
                            className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                          >
                            <Globe className="size-3" />
                            {host}
                          </span>
                        ))}
                        {releaseCustomHosts && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary dark:bg-primary/16">
                            <Server className="size-3" />
                            {t("customHostsLabel")}
                          </span>
                        )}
                        {releaseBlobQuotaMB !== undefined && (
                          <span
                            data-release-blob-quota={releaseBlobQuotaMB}
                            className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          >
                            {t("blobQuotaLabel")}: {t("blobQuotaValue", { mb: releaseBlobQuotaMB })}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant={isCurrent ? "outline" : mode === "switch" ? "secondary" : "default"}
                    disabled={locked || isCurrent || Boolean(withdrawn)}
                    onClick={() => void requestInstall(marketPlugin, release, mode)}
                  >
                    {isThisBusy && <Spinner data-icon="inline-start" />}
                    {t(
                      isCurrent
                        ? "detailVersionCurrent"
                        : isThisBusy
                          ? mode === "update"
                            ? "updating"
                            : mode === "switch"
                              ? "detailSwitching"
                              : "installing"
                          : mode === "update"
                            ? "update"
                            : mode === "switch"
                              ? "detailSwitchVersion"
                              : "install"
                    )}
                  </Button>
                </div>
              )
            })}
            {compatibleReleases.length > DEFAULT_VISIBLE_VERSIONS && (
              <button
                type="button"
                data-plugin-versions-toggle=""
                onClick={() => setExpandedVersionsFor(versionsExpanded ? null : pluginId)}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 px-4 py-3 text-xs font-medium text-primary transition-colors active:bg-muted/60"
              >
                {versionsExpanded
                  ? t("detailCollapseVersions")
                  : t("detailShowAllVersions", { count: compatibleReleases.length })}
                {versionsExpanded ? (
                  <ChevronUp className="size-3.5" />
                ) : (
                  <ChevronDown className="size-3.5" />
                )}
              </button>
            )}
          </GroupedList>
        </SettingsSection>
      )}

      <SettingsSection title={t("detailSectionInfo")}>
        <GroupedList inset="edge">
          {marketPlugin?.trust === "verified" && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("detailTrust")}</span>
              <span
                title={t("verifiedTooltip")}
                data-plugin-trust="verified"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
              >
                <ShieldCheck className="size-3.5 shrink-0" />
                {t("verifiedLabel")}
              </span>
            </div>
          )}
          {displayAuthor && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("detailAuthor")}</span>
              <span className="font-mono text-xs text-foreground">{displayAuthor}</span>
            </div>
          )}
          {(marketStats?.[pluginId]?.downloadsTotal ?? 0) > 0 && (
            <div
              data-detail-downloads={pluginId}
              className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
            >
              <span className="text-muted-foreground">{t("detailDownloads")}</span>
              <span className="font-mono text-xs text-foreground">
                {formatDownloadCount(marketStats![pluginId]!.downloadsTotal, locale)}
                {marketStats![pluginId]!.downloads7d > 0
                  ? ` · ${t("detailDownloads7d", {
                      count: formatDownloadCount(marketStats![pluginId]!.downloads7d, locale),
                    })}`
                  : ""}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
            <span className="text-muted-foreground">{t("detailPluginId")}</span>
            <span className="font-mono text-xs text-foreground">{pluginId}</span>
          </div>
          {installedManifest && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("detailKind")}</span>
              <span className="inline-flex items-center gap-1 font-mono text-xs text-foreground">
                <Package className="size-3.5 text-muted-foreground" />
                {installedManifest.kind}
              </span>
            </div>
          )}
          {minAppVersion && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("detailMinAppVersion")}</span>
              <span className="font-mono text-xs text-foreground">≥ v{minAppVersion}</span>
            </div>
          )}
          {platforms.length > 0 && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("detailPlatforms")}</span>
              <span className="font-mono text-xs text-foreground">{platforms.join(", ")}</span>
            </div>
          )}
          {requiresEntries.length > 0 && (
            <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("detailRequires")}</span>
              <span className="font-mono text-xs text-foreground">
                {requiresEntries.map(([id, range]) => `${id} (${range})`).join(", ")}
              </span>
            </div>
          )}
          {declaredCapabilities.length > 0 && (
            <div
              data-detail-native-capabilities=""
              className="flex flex-col gap-2 px-4 py-3 text-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="text-muted-foreground">{t("detailNativeCapabilities")}</span>
                <span className="text-right font-mono text-xs break-all text-foreground">
                  {declaredCapabilities.join(", ")}
                </span>
              </div>
              {missingCapabilities.length > 0 && (
                <p
                  data-detail-native-capability-warning=""
                  className="text-xs leading-relaxed text-muted-foreground"
                >
                  {t("detailNativeCapabilitiesUnavailable", {
                    capabilities: missingCapabilities.join(", "),
                  })}
                </p>
              )}
            </div>
          )}
        </GroupedList>
      </SettingsSection>

      {renderDetailFooter?.({
        pluginId,
        marketPlugin,
        stats: marketStats?.[pluginId],
        installedVersion,
        isInstalled,
        isEnabled,
        inDialog,
      })}

      <InstallConfirmDialog
        pending={
          pendingRelease
            ? {
                plugin: pendingRelease.plugin,
                release: pendingRelease.release,
                isUpdate: pendingRelease.mode === "update",
              }
            : null
        }
        locked={locked}
        nativeCapabilities={nativeCapabilities}
        t={t}
        onCancel={() => setPendingRelease(null)}
        onConfirm={() => void confirmPendingRelease()}
      />
      {confirmationDialog}
    </div>
  )
}

export const PluginDetailPage: SlotComponent<PluginDetailPageProps> = (props) => {
  const {
    t,
    locale,
    renderSlot,
    enablePlugin,
    disablePlugin,
    isProtected,
    runAction,
    uninstallPlugin,
    installFromUrl,
    getMarketUrl,
    getAppVersion,
    getNativeCapabilities,
    getLoadErrors,
    getPlatform,
    confirmUninstall,
    getActiveShell,
    setActiveShell,
    getDefaultShell,
    getActiveTheme,
    setActiveTheme,
    openThemeSettings,
    markSessionInstalled,
    clearSessionInstalled,
    hasService,
    openPluginDetail,
    navigateBack,
    useLocation,
    useStates,
    useUi,
    useEnvironment,
    usePreference,
    useInstalling,
    useActivity,
  } = props

  const location = useLocation()
  const states = useStates()
  const uiSnapshot = useUi()
  const environment = useEnvironment()
  const preference = usePreference()
  const installing = useInstalling()
  const { busyId, packages } = useActivity()
  const isMobile = useIsMobile()
  const currentFormFactor: PluginFormFactor = isMobile ? "mobile" : "desktop"
  const locked = busyId !== null || installing.length > 0
  const { confirm: confirmWithDialog, dialog: appearanceConfirmDialog } = useConfirmationDialog(t)

  const pluginId = location.params.id?.trim() ?? ""
  const marketEnabled = preference.marketEnabled ?? false
  const customMarketUrl = preference.customMarketUrl ?? ""
  const [defaultMarketUrl] = useState(() => getMarketUrl())
  const marketSource = customMarketUrl.trim() || defaultMarketUrl
  const marketUrl = marketEnabled ? marketSource : undefined

  const activeShellId = preference.activeShell ?? getActiveShell?.() ?? getDefaultShell?.()
  const activeThemeId = preference.activeTheme ?? getActiveTheme?.() ?? ""

  const renderAppearanceAction = uiSnapshot
    ? (
        targetId: string,
        status: string,
        pluginName: string,
        formFactors?: readonly PluginFormFactor[]
      ) =>
        renderPluginAppearanceAction(
          {
            t,
            uiSnapshot,
            activeShellId,
            defaultShellId: getDefaultShell?.(),
            activeThemeId,
            locked,
            currentFormFactor,
            confirmPrompt: (message) =>
              confirmUninstall ? confirmUninstall(message) : confirmWithDialog(message),
            setActiveShell,
            setActiveTheme,
            openThemeSettings,
          },
          targetId,
          status,
          pluginName,
          formFactors
        )
    : undefined

  return (
    <>
      {appearanceConfirmDialog}
      <PluginDetailContent
        key={marketUrl}
        enableMarket={!marketEnabled && marketSource ? props.enableMarket : undefined}
        launchPlugin={props.launchAction(location)}
        pluginId={pluginId}
        marketUrl={marketUrl}
        t={t}
        locale={locale}
        states={states}
        packages={packages}
        installing={installing}
        busyId={busyId}
        appVersion={getAppVersion()}
        platform={getPlatform()}
        nativeCapabilities={getNativeCapabilities()}
        environment={environment}
        hasService={hasService}
        loadErrors={getLoadErrors()}
        enablePlugin={enablePlugin}
        disablePlugin={disablePlugin}
        isProtected={isProtected}
        runAction={runAction}
        uninstallPlugin={uninstallPlugin}
        installFromUrl={installFromUrl}
        confirmUninstall={confirmUninstall}
        renderAppearanceAction={renderAppearanceAction}
        onInstalled={markSessionInstalled}
        onUninstalled={clearSessionInstalled}
        openPluginDetail={openPluginDetail}
        navigateBack={navigateBack}
        renderDetailFooter={(owner) => renderSlot("plugins.detail.footer", owner)}
      />
    </>
  )
}
