import semver from "semver"
import {
  isDeclaredHostArray,
  MANIFEST_RELEASE_METADATA_FIELDS,
  MAX_PLUGIN_BLOB_QUOTA_MB,
  pickPluginReleaseMetadata,
  PLUGIN_API_VERSION,
  type PluginFormFactor,
  type PluginManifest,
  type PluginReleaseMetadata,
} from "./manifest"
import type { HostPlatform } from "./host-bridge"

export type PluginPlatform = HostPlatform | "native" | "*"
export type MarketplacePluginTrust = "verified" | "unreviewed"

export interface MarketplacePluginWithdrawn {
  readonly reason: string
  readonly replacedBy?: string
}

export interface MarketplaceRelease extends PluginReleaseMetadata {
  platforms: PluginPlatform[]
  zipUrl: string
  sha256: string
  size: number
  publishedAt: string
  changelog?: string
}

export interface MarketplaceReleasePublishInfo {
  platforms: PluginPlatform[]
  zipUrl: string
  sha256: string
  size: number
  publishedAt: string
  changelog?: string
}

/**
 * Build a complete `MarketplaceRelease` directly from a plugin `manifest.json`
 * and archive publishing metadata so every manifest field (including `hosts`
 * and `customHosts`) is preserved identically in `plugins.json`.
 */
export function createMarketplaceReleaseFromManifest(
  manifest: PluginManifest,
  publish: MarketplaceReleasePublishInfo
): MarketplaceRelease {
  return {
    ...pickPluginReleaseMetadata(manifest),
    platforms: [...publish.platforms],
    zipUrl: publish.zipUrl,
    sha256: publish.sha256,
    size: publish.size,
    publishedAt: publish.publishedAt,
    ...(typeof publish.changelog === "string" && publish.changelog.length > 0
      ? { changelog: publish.changelog }
      : {}),
  }
}

function normalizeComparableFieldValue(
  field: keyof PluginReleaseMetadata,
  value: unknown
): unknown {
  if (value === undefined) return undefined
  if (
    field === "formFactors" ||
    field === "nativeCapabilities" ||
    field === "hosts" ||
    field === "inject" ||
    field === "provides"
  ) {
    if (!Array.isArray(value)) return value
    if (value.length === 0 && field !== "formFactors") return undefined
    return [...value].sort()
  }
  if (field === "requires") {
    if (!isPlainRecord(value)) return value
    const keys = Object.keys(value).sort()
    if (keys.length === 0) return undefined
    return Object.fromEntries(keys.map((key) => [key, value[key]]))
  }
  return value
}

/**
 * Compare every shared manifest/release field between a marketplace release entry
 * and the packaged `manifest.json`, returning human-readable drift descriptions.
 */
export function findReleaseManifestMismatches(
  release: PluginReleaseMetadata,
  manifest: PluginManifest
): string[] {
  const issues: string[] = []
  for (const field of MANIFEST_RELEASE_METADATA_FIELDS) {
    const left = normalizeComparableFieldValue(field, release[field])
    const right = normalizeComparableFieldValue(field, manifest[field])
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      issues.push(
        `${field} mismatch: release has ${JSON.stringify(release[field])}, manifest has ${JSON.stringify(manifest[field])}`
      )
    }
  }
  return issues
}

export interface MarketplacePlugin {
  id: string
  name: string
  summary: string
  author: string
  trust: MarketplacePluginTrust
  readonly withdrawn?: MarketplacePluginWithdrawn
  /** Optional GitHub `"owner/repo"` slug for source code and issue reporting. */
  readonly repository?: string
  homepage?: string
  icon?: string
  categories: string[]
  versions: MarketplaceRelease[]
}

/** Aggregated per-plugin download metrics published alongside the market index. */
export interface MarketplacePluginStats {
  readonly downloadsTotal: number
  readonly downloads7d: number
  readonly downloads30d: number
}

/** Public schemaVersion 1 download stats payload (`/api/plugins/stats`). */
export interface MarketplaceStatsIndex {
  readonly schemaVersion: 1
  readonly updatedAt: string
  readonly lastCompletedDay?: string
  readonly plugins: Readonly<Record<string, MarketplacePluginStats>>
}

/** Owner props passed to `plugins.market.toolbar` list slot contributions. */
export interface PluginMarketToolbarSlotOwner {
  readonly mode: "discover" | "categories"
  readonly selectedCategory: string
  readonly searchQuery: string
  readonly hideInstalled: boolean
  readonly plugins: readonly MarketplacePlugin[]
  readonly filteredPlugins: readonly MarketplacePlugin[]
  readonly bundles: readonly MarketplaceBundle[]
  readonly categories: readonly MarketplaceCategory[]
  readonly stats?: Readonly<Record<string, MarketplacePluginStats>>
}

/** Owner props passed to `plugins.market.view` chain slot contributions. */
export interface PluginMarketViewSlotOwner extends PluginMarketToolbarSlotOwner {
  readonly installedIds: ReadonlySet<string>
  readonly openPluginDetail: (id: string) => void
  readonly selectCategory: (category: string) => void
}

/** Owner props passed to `plugins.detail.footer` list slot contributions. */
export interface PluginDetailFooterSlotOwner {
  readonly pluginId: string
  readonly marketPlugin?: MarketplacePlugin
  readonly stats?: MarketplacePluginStats
  readonly installedVersion?: string
  readonly isInstalled: boolean
  readonly isEnabled: boolean
  readonly inDialog: boolean
}

/** Curated set of plugins recommended for one school. */
export interface MarketplaceBundle {
  id: string
  name: string
  schoolId: string
  pluginIds: string[]
}

/** Localized marketplace category metadata published by the registry. */
export interface MarketplaceCategory {
  id: string
  labels: Record<string, string>
  icon?: string
}

/** Editorial spotlight item promoted at the top of the marketplace Discover view. */
export interface MarketplaceFeaturedItem {
  readonly id: string
  readonly pluginId: string
  readonly eyebrow?: Readonly<Record<string, string>>
  readonly title?: Readonly<Record<string, string>>
  readonly tagline: Readonly<Record<string, string>>
  readonly coverImage?: string
  readonly schoolId?: string
  readonly startsAt?: string
  readonly expireAt?: string
}

export interface MarketplaceIndex {
  schemaVersion: 1
  updatedAt: string
  plugins: MarketplacePlugin[]
  /** Optional so indexes published before bundles existed remain valid. */
  bundles?: MarketplaceBundle[]
  /** Optional so indexes published before dynamic categories remain valid. */
  categories?: MarketplaceCategory[]
  /** Optional editorial spotlight items displayed at the top of the Discover view. */
  featured?: MarketplaceFeaturedItem[]
}

const MARKET_CACHE_PREFIX = "orahako-plugin-market-cache:"
const MARKET_STATS_CACHE_PREFIX = "orahako-plugin-market-stats-cache:"
const DEFAULT_MARKET_API_URL = "https://orahako.welain.com/api/plugins"
const DEFAULT_MARKET_STATS_URL = "https://orahako.welain.com/api/plugins/stats"
const DEFAULT_MARKET_RAW_URL =
  "https://raw.githubusercontent.com/orahako-community/plugin-registry/index/plugins.json"
const GITHUB_RAW_PREFIX = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/
const JSDELIVR_GH_PREFIX = /^https:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/

/**
 * Resolve the default market index through EdgeOne with GitHub Raw fallback.
 * Other GitHub Raw and jsDelivr URLs prefer jsDelivr; custom URLs are returned as-is.
 */
export function resolveMarketUrls(url: string): readonly string[] {
  if (url === DEFAULT_MARKET_API_URL || url === DEFAULT_MARKET_RAW_URL) {
    return [DEFAULT_MARKET_API_URL, DEFAULT_MARKET_RAW_URL]
  }
  const rawMatch = GITHUB_RAW_PREFIX.exec(url)
  if (rawMatch) {
    const [, owner, repo, ref, filePath] = rawMatch
    return [`https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${filePath}`, url]
  }
  const cdnMatch = JSDELIVR_GH_PREFIX.exec(url)
  if (cdnMatch) {
    const [, owner, repo, ref, filePath] = cdnMatch
    return [url, `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`]
  }
  return [url]
}

/**
 * Resolve the companion download stats endpoint for a marketplace index URL.
 */
export function resolveMarketStatsUrl(indexUrl: string): string | undefined {
  if (indexUrl === DEFAULT_MARKET_API_URL || indexUrl === DEFAULT_MARKET_RAW_URL) {
    return DEFAULT_MARKET_STATS_URL
  }
  try {
    const parsed = new URL(indexUrl)
    if (parsed.pathname.endsWith("/plugins")) {
      parsed.pathname = `${parsed.pathname}/stats`
      return parsed.toString()
    }
    if (parsed.pathname.endsWith("/plugins.json")) {
      parsed.pathname = parsed.pathname.replace(/\/plugins\.json$/, "/stats.json")
      return parsed.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}

export interface PluginMarketResult {
  index: MarketplaceIndex
  stale: boolean
}

/**
 * Compare running `appVersion` against a plugin's `minAppVersion`.
 *
 * When `minAppVersion` has no prerelease identifier (e.g. `"0.15.0"`), prerelease
 * builds of that release line (e.g. `"0.15.0-canary.1"`, `"0.15.0-beta.1"`) are
 * treated as compatible by comparing `major.minor.patch`. When `minAppVersion`
 * explicitly declares a prerelease identifier, strict SemVer ordering applies.
 */
export function isAppVersionCompatible(appVersion: string, minAppVersion: string): boolean {
  const parsedApp = semver.parse(appVersion)
  const parsedMin = semver.parse(minAppVersion)
  if (!parsedApp || !parsedMin) return false
  if (parsedMin.prerelease.length > 0) {
    return semver.gte(parsedApp, parsedMin)
  }
  const appBase = `${parsedApp.major}.${parsedApp.minor}.${parsedApp.patch}`
  return semver.gte(appBase, parsedMin)
}

export function isReleasePlatformCompatible(
  platforms: readonly PluginPlatform[] | undefined,
  platform: PluginPlatform
): boolean {
  if (!platforms || platforms.length === 0 || platforms.includes("*")) return true
  if (platforms.includes(platform)) return true
  return platform !== "web" && platforms.includes("native")
}

/**
 * Filter by API, platform, and app version only. `nativeCapabilities` is retained for
 * caller compatibility and for capability disclosure/degradation hints; optional native
 * enhancements must not hide a release. Platform restrictions belong to `platforms`.
 */
export function listCompatibleReleases(
  plugin: MarketplacePlugin,
  appVersion: string,
  platform: PluginPlatform,
  nativeCapabilities: readonly string[] = []
): MarketplaceRelease[] {
  // Keep the capability snapshot in the public signature without making it a compatibility gate.
  void nativeCapabilities
  return plugin.versions
    .filter((release) => release.apiVersion === PLUGIN_API_VERSION)
    .filter((release) => isReleasePlatformCompatible(release.platforms, platform))
    .filter(
      (release) =>
        !release.minAppVersion || isAppVersionCompatible(appVersion, release.minAppVersion)
    )
    .sort((a, b) => semver.rcompare(a.version, b.version))
}

export function selectCompatibleRelease(
  plugin: MarketplacePlugin,
  appVersion: string,
  platform: PluginPlatform,
  nativeCapabilities: readonly string[] = []
): MarketplaceRelease | undefined {
  return listCompatibleReleases(plugin, appVersion, platform, nativeCapabilities)[0]
}

/** Only native Harmony themes need the bridge to run. Feature plugins may fall back. */
export function isUnavailableHarmonyTheme(
  target: {
    readonly kind?: PluginManifest["kind"]
    readonly nativeCapabilities?: readonly string[]
  },
  platform: PluginPlatform | undefined,
  capabilities: readonly string[] | undefined
): boolean {
  return (
    platform === "harmony" &&
    target.kind === "theme" &&
    target.nativeCapabilities?.includes("native.immersive-material@1") === true &&
    !capabilities?.includes("native.immersive-material@1")
  )
}

export type PluginIncompatibilityReason =
  | { readonly kind: "harmony-theme-unavailable" }
  | {
      readonly kind: "scope"
      readonly requiredScopes: readonly string[]
      readonly currentScopeId: string | null
    }
  | { readonly kind: "provider-unsupported"; readonly pluginId: string }
  | {
      readonly kind: "missing-dependency"
      readonly pluginId: string
      readonly requiredRange: string
    }
  | { readonly kind: "missing-service"; readonly service: string }

export interface PluginCompatibilityResult {
  readonly compatible: boolean
  readonly reason?: PluginIncompatibilityReason
}

export interface PluginCompatibilityContext {
  readonly platform?: PluginPlatform
  readonly nativeCapabilities?: readonly string[]
  readonly scopeId: string | null
  readonly supportedPlugins?: readonly string[]
  /** Registered/installed plugin versions by id (builtin + external). */
  readonly installedPlugins?: ReadonlyMap<string, string>
  /** Optional check for whether a required root service is available in the active runtime. */
  readonly hasService?: (name: string) => boolean
}

export function evaluatePluginCompatibility(
  target: {
    readonly id: string
    readonly kind?: PluginManifest["kind"]
    readonly nativeCapabilities?: readonly string[]
    readonly scopes?: readonly string[]
    readonly requires?: Readonly<Record<string, string>>
    readonly inject?: readonly string[]
    readonly providerIndependent?: boolean
  },
  ctx: PluginCompatibilityContext
): PluginCompatibilityResult {
  if (isUnavailableHarmonyTheme(target, ctx.platform, ctx.nativeCapabilities)) {
    return { compatible: false, reason: { kind: "harmony-theme-unavailable" } }
  }
  const scopes = target.scopes
  if (scopes && scopes.length > 0 && !scopes.includes("*")) {
    if (ctx.scopeId === null || !scopes.includes(ctx.scopeId)) {
      return {
        compatible: false,
        reason: {
          kind: "scope",
          requiredScopes: scopes,
          currentScopeId: ctx.scopeId,
        },
      }
    }
  }

  if (
    !target.providerIndependent &&
    ctx.supportedPlugins !== undefined &&
    !ctx.supportedPlugins.includes(target.id)
  ) {
    return {
      compatible: false,
      reason: {
        kind: "provider-unsupported",
        pluginId: target.id,
      },
    }
  }

  if (target.requires && ctx.installedPlugins) {
    for (const [depId, range] of Object.entries(target.requires)) {
      const installedVersion = ctx.installedPlugins.get(depId)
      if (!installedVersion || !semver.satisfies(installedVersion, range)) {
        return {
          compatible: false,
          reason: {
            kind: "missing-dependency",
            pluginId: depId,
            requiredRange: range,
          },
        }
      }
    }
  }

  if (target.inject && ctx.hasService) {
    for (const service of target.inject) {
      if (!ctx.hasService(service)) {
        return {
          compatible: false,
          reason: {
            kind: "missing-service",
            service,
          },
        }
      }
    }
  }

  return { compatible: true }
}

export interface AvailablePluginUpdate {
  plugin: MarketplacePlugin
  release: MarketplaceRelease
  currentVersion: string
}

export function findAvailableUpdates(
  index: MarketplaceIndex,
  installed: readonly { id: string; version: string }[],
  appVersion: string,
  platform: PluginPlatform,
  nativeCapabilities: readonly string[] = []
): AvailablePluginUpdate[] {
  const versions = new Map(installed.map((plugin) => [plugin.id, plugin.version]))
  return index.plugins.flatMap((plugin) => {
    if (plugin.withdrawn) return []
    const currentVersion = versions.get(plugin.id)
    if (!currentVersion) return []
    const release = selectCompatibleRelease(plugin, appVersion, platform, nativeCapabilities)
    if (!release || !semver.gt(release.version, currentVersion)) return []
    return [{ plugin, release, currentVersion }]
  })
}

export interface MarketCacheStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface LoadPluginMarketOptions {
  readonly cache?: MarketCacheStorage | null
}

function defaultMarketCache(): MarketCacheStorage | undefined {
  return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : undefined
}

export function loadCachedPluginMarket(
  indexUrl: string,
  cache: MarketCacheStorage | null | undefined = defaultMarketCache()
): PluginMarketResult | undefined {
  if (!cache) return undefined
  try {
    const cached = cache.getItem(`${MARKET_CACHE_PREFIX}${encodeURIComponent(indexUrl)}`)
    return cached ? { index: validateMarketplaceIndex(JSON.parse(cached)), stale: true } : undefined
  } catch {
    return undefined
  }
}

export async function loadPluginMarket(
  indexUrl: string,
  options: LoadPluginMarketOptions = {}
): Promise<PluginMarketResult> {
  const cache = options.cache === undefined ? defaultMarketCache() : options.cache
  const candidates = resolveMarketUrls(indexUrl)
  let lastError: unknown
  for (const candidateUrl of candidates) {
    try {
      const response = await fetch(candidateUrl, { cache: "no-store" })
      if (!response.ok) throw new Error(`Plugin market returned HTTP ${response.status}`)
      const index = validateMarketplaceIndex(await response.json())
      if (cache) {
        try {
          cache.setItem(
            `${MARKET_CACHE_PREFIX}${encodeURIComponent(indexUrl)}`,
            JSON.stringify(index)
          )
        } catch {
          // A fresh index remains usable when persistent storage is unavailable.
        }
      }
      return { index, stale: false }
    } catch (error) {
      lastError = error
    }
  }
  if (cache) {
    try {
      const cached = cache.getItem(`${MARKET_CACHE_PREFIX}${encodeURIComponent(indexUrl)}`)
      if (cached) return { index: validateMarketplaceIndex(JSON.parse(cached)), stale: true }
    } catch {
      // Fall through to the network error when no valid cache exists.
    }
  }
  throw lastError
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isPlatform(value: unknown): value is PluginPlatform {
  return isNonEmptyString(value)
}

function isFormFactor(value: unknown): value is PluginFormFactor {
  return value === "desktop" || value === "mobile"
}

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function isTrustLevel(value: unknown): value is MarketplacePluginTrust {
  return value === "verified" || value === "unreviewed"
}

function parseWithdrawn(value: unknown): MarketplacePluginWithdrawn | undefined {
  if (!isPlainRecord(value) || !isNonEmptyString(value.reason)) return undefined
  if (value.replacedBy !== undefined && !isNonEmptyString(value.replacedBy)) return undefined
  return {
    reason: value.reason.trim(),
    ...(value.replacedBy !== undefined ? { replacedBy: value.replacedBy.trim() } : {}),
  }
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyString)
}

function isSemverRangeRecord(value: unknown): value is Record<string, string> {
  if (!isPlainRecord(value)) return false
  return Object.values(value).every(
    (range): range is string => typeof range === "string" && Boolean(semver.validRange(range))
  )
}

export function validateMarketplaceIndex(input: unknown): MarketplaceIndex {
  if (!isPlainRecord(input)) throw new Error("Plugin market index must be an object")
  if (
    input.schemaVersion !== 1 ||
    typeof input.updatedAt !== "string" ||
    !Array.isArray(input.plugins)
  ) {
    throw new Error("Unsupported plugin market index")
  }

  const plugins: MarketplacePlugin[] = []
  for (const rawPlugin of input.plugins) {
    if (
      !isPlainRecord(rawPlugin) ||
      typeof rawPlugin.id !== "string" ||
      typeof rawPlugin.name !== "string" ||
      !isTrustLevel(rawPlugin.trust) ||
      !Array.isArray(rawPlugin.versions)
    ) {
      throw new Error("Invalid plugin market entry")
    }
    const withdrawn =
      rawPlugin.withdrawn !== undefined ? parseWithdrawn(rawPlugin.withdrawn) : undefined
    if (rawPlugin.withdrawn !== undefined && !withdrawn) {
      throw new Error("Invalid plugin market entry")
    }
    if (
      rawPlugin.repository !== undefined &&
      (typeof rawPlugin.repository !== "string" || !GITHUB_REPO_PATTERN.test(rawPlugin.repository))
    ) {
      throw new Error("Invalid plugin market entry")
    }

    const versions: MarketplaceRelease[] = []
    for (const rawRelease of rawPlugin.versions) {
      if (
        !isPlainRecord(rawRelease) ||
        typeof rawRelease.version !== "string" ||
        !semver.valid(rawRelease.version) ||
        !Number.isSafeInteger(rawRelease.apiVersion) ||
        typeof rawRelease.apiVersion !== "number" ||
        rawRelease.apiVersion <= 0 ||
        !Array.isArray(rawRelease.platforms) ||
        !rawRelease.platforms.every(isPlatform) ||
        (rawRelease.formFactors !== undefined &&
          (!Array.isArray(rawRelease.formFactors) ||
            rawRelease.formFactors.length === 0 ||
            !rawRelease.formFactors.every(isFormFactor) ||
            new Set(rawRelease.formFactors).size !== rawRelease.formFactors.length)) ||
        (rawRelease.scopes !== undefined &&
          (!isNonEmptyStringArray(rawRelease.scopes) ||
            rawRelease.scopes.length === 0 ||
            new Set(rawRelease.scopes).size !== rawRelease.scopes.length)) ||
        (rawRelease.nativeCapabilities !== undefined &&
          !isNonEmptyStringArray(rawRelease.nativeCapabilities)) ||
        (rawRelease.hosts !== undefined && !isDeclaredHostArray(rawRelease.hosts)) ||
        (rawRelease.customHosts !== undefined && typeof rawRelease.customHosts !== "boolean") ||
        (rawRelease.blobQuotaMB !== undefined &&
          (typeof rawRelease.blobQuotaMB !== "number" ||
            !Number.isInteger(rawRelease.blobQuotaMB) ||
            rawRelease.blobQuotaMB < 1 ||
            rawRelease.blobQuotaMB > MAX_PLUGIN_BLOB_QUOTA_MB)) ||
        (rawRelease.inject !== undefined && !isNonEmptyStringArray(rawRelease.inject)) ||
        (rawRelease.provides !== undefined && !isNonEmptyStringArray(rawRelease.provides)) ||
        (rawRelease.requires !== undefined && !isSemverRangeRecord(rawRelease.requires)) ||
        (rawRelease.minAppVersion !== undefined &&
          (typeof rawRelease.minAppVersion !== "string" ||
            !semver.valid(rawRelease.minAppVersion))) ||
        typeof rawRelease.zipUrl !== "string" ||
        typeof rawRelease.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(rawRelease.sha256) ||
        typeof rawRelease.size !== "number" ||
        !Number.isSafeInteger(rawRelease.size) ||
        rawRelease.size <= 0
      ) {
        throw new Error(`Invalid release for plugin ${rawPlugin.id}`)
      }

      versions.push({
        version: rawRelease.version,
        apiVersion: rawRelease.apiVersion,
        ...(typeof rawRelease.minAppVersion === "string"
          ? { minAppVersion: rawRelease.minAppVersion }
          : {}),
        platforms: [...rawRelease.platforms],
        ...(rawRelease.formFactors ? { formFactors: [...rawRelease.formFactors] } : {}),
        ...(rawRelease.scopes ? { scopes: [...rawRelease.scopes] } : {}),
        ...(rawRelease.nativeCapabilities
          ? { nativeCapabilities: [...rawRelease.nativeCapabilities] }
          : {}),
        ...(rawRelease.hosts ? { hosts: [...rawRelease.hosts] } : {}),
        ...(typeof rawRelease.customHosts === "boolean"
          ? { customHosts: rawRelease.customHosts }
          : {}),
        ...(typeof rawRelease.blobQuotaMB === "number"
          ? { blobQuotaMB: rawRelease.blobQuotaMB }
          : {}),
        ...(rawRelease.inject ? { inject: [...rawRelease.inject] } : {}),
        ...(rawRelease.provides ? { provides: [...rawRelease.provides] } : {}),
        ...(rawRelease.requires ? { requires: { ...rawRelease.requires } } : {}),
        zipUrl: rawRelease.zipUrl,
        sha256: rawRelease.sha256,
        size: rawRelease.size,
        publishedAt: typeof rawRelease.publishedAt === "string" ? rawRelease.publishedAt : "",
        ...(typeof rawRelease.changelog === "string" ? { changelog: rawRelease.changelog } : {}),
      })
    }

    plugins.push({
      id: rawPlugin.id,
      name: rawPlugin.name,
      summary: typeof rawPlugin.summary === "string" ? rawPlugin.summary : "",
      author: typeof rawPlugin.author === "string" ? rawPlugin.author : "",
      trust: rawPlugin.trust,
      ...(withdrawn !== undefined ? { withdrawn } : {}),
      ...(typeof rawPlugin.repository === "string" ? { repository: rawPlugin.repository } : {}),
      ...(typeof rawPlugin.homepage === "string" ? { homepage: rawPlugin.homepage } : {}),
      ...(typeof rawPlugin.icon === "string" ? { icon: rawPlugin.icon } : {}),
      categories: Array.isArray(rawPlugin.categories)
        ? rawPlugin.categories.filter((c): c is string => typeof c === "string")
        : [],
      versions,
    })
  }

  const bundles =
    input.bundles !== undefined ? validateMarketplaceBundles(input.bundles) : undefined
  const categories =
    input.categories !== undefined ? validateMarketplaceCategories(input.categories) : undefined
  const featured =
    input.featured !== undefined ? validateMarketplaceFeatured(input.featured) : undefined

  return {
    schemaVersion: 1,
    updatedAt: input.updatedAt,
    plugins,
    ...(bundles !== undefined ? { bundles } : {}),
    ...(categories !== undefined ? { categories } : {}),
    ...(featured !== undefined ? { featured } : {}),
  }
}

function validateMarketplaceBundles(bundles: unknown): MarketplaceBundle[] {
  if (!Array.isArray(bundles)) throw new Error("Invalid plugin market bundles")
  const ids = new Set<string>()
  const validated: MarketplaceBundle[] = []
  for (const bundle of bundles) {
    if (
      !isPlainRecord(bundle) ||
      !isNonEmptyString(bundle.id) ||
      !isNonEmptyString(bundle.name) ||
      !isNonEmptyString(bundle.schoolId) ||
      !Array.isArray(bundle.pluginIds)
    ) {
      throw new Error("Invalid plugin market bundle")
    }
    if (ids.has(bundle.id)) throw new Error(`Duplicate bundle id: ${bundle.id}`)
    ids.add(bundle.id)
    const pluginIds = new Set<string>()
    const resolvedPluginIds: string[] = []
    for (const pluginId of bundle.pluginIds) {
      if (!isNonEmptyString(pluginId)) {
        throw new Error(`Invalid plugin id in bundle ${bundle.id}`)
      }
      if (pluginIds.has(pluginId)) {
        throw new Error(`Duplicate plugin id in bundle ${bundle.id}: ${pluginId}`)
      }
      pluginIds.add(pluginId)
      resolvedPluginIds.push(pluginId)
    }
    validated.push({
      id: bundle.id,
      name: bundle.name,
      schoolId: bundle.schoolId,
      pluginIds: resolvedPluginIds,
    })
  }
  return validated
}

function validateMarketplaceCategories(categories: unknown): MarketplaceCategory[] {
  if (!Array.isArray(categories)) throw new Error("Invalid plugin market categories")
  const ids = new Set<string>()
  const validated: MarketplaceCategory[] = []
  for (const category of categories) {
    if (
      !isPlainRecord(category) ||
      !isNonEmptyString(category.id) ||
      !isPlainRecord(category.labels)
    ) {
      throw new Error("Invalid plugin market category")
    }
    const id = category.id.trim()
    if (ids.has(id)) throw new Error(`Duplicate category id: ${id}`)
    ids.add(id)

    const labelEntries = Object.entries(category.labels)
    if (labelEntries.length === 0) {
      throw new Error(`Invalid labels for category ${id}`)
    }
    const labels: Record<string, string> = {}
    for (const [locale, text] of labelEntries) {
      if (!isNonEmptyString(locale) || !isNonEmptyString(text)) {
        throw new Error(`Invalid label "${locale}" for category ${id}`)
      }
      labels[locale.trim()] = text.trim()
    }

    if (category.icon !== undefined && !isNonEmptyString(category.icon)) {
      throw new Error(`Invalid icon for category ${id}`)
    }

    validated.push({
      id,
      labels,
      ...(category.icon !== undefined ? { icon: category.icon.trim() } : {}),
    })
  }
  return validated
}

function validateLocalizedTextRecord(
  value: unknown,
  fieldName: string,
  ownerLabel: string
): Record<string, string> {
  if (!isPlainRecord(value)) {
    throw new Error(`Invalid ${fieldName} for ${ownerLabel}`)
  }
  const entries = Object.entries(value)
  if (entries.length === 0) {
    throw new Error(`Invalid ${fieldName} for ${ownerLabel}`)
  }
  const normalized: Record<string, string> = {}
  for (const [locale, text] of entries) {
    if (!isNonEmptyString(locale) || !isNonEmptyString(text)) {
      throw new Error(`Invalid ${fieldName} "${locale}" for ${ownerLabel}`)
    }
    normalized[locale.trim()] = text.trim()
  }
  return normalized
}

function isValidIsoTimestamp(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value))
}

function isValidCoverImageUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false
  const trimmed = value.trim()
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    (trimmed.startsWith("/") && !trimmed.startsWith("//"))
  )
}

function validateMarketplaceFeatured(featured: unknown): MarketplaceFeaturedItem[] {
  if (!Array.isArray(featured)) throw new Error("Invalid plugin market featured list")
  const ids = new Set<string>()
  const validated: MarketplaceFeaturedItem[] = []
  for (const entry of featured) {
    if (!isPlainRecord(entry) || !isNonEmptyString(entry.id) || !isNonEmptyString(entry.pluginId)) {
      throw new Error("Invalid plugin market featured item")
    }
    const id = entry.id.trim()
    if (ids.has(id)) throw new Error(`Duplicate featured id: ${id}`)
    ids.add(id)

    const pluginId = entry.pluginId.trim()
    const tagline = validateLocalizedTextRecord(entry.tagline, "tagline", `featured item ${id}`)
    const eyebrow =
      entry.eyebrow !== undefined
        ? validateLocalizedTextRecord(entry.eyebrow, "eyebrow", `featured item ${id}`)
        : undefined
    const title =
      entry.title !== undefined
        ? validateLocalizedTextRecord(entry.title, "title", `featured item ${id}`)
        : undefined

    if (entry.coverImage !== undefined && !isValidCoverImageUrl(entry.coverImage)) {
      throw new Error(`Invalid coverImage for featured item ${id}`)
    }
    if (entry.schoolId !== undefined && !isNonEmptyString(entry.schoolId)) {
      throw new Error(`Invalid schoolId for featured item ${id}`)
    }
    if (entry.startsAt !== undefined && !isValidIsoTimestamp(entry.startsAt)) {
      throw new Error(`Invalid startsAt for featured item ${id}`)
    }
    if (entry.expireAt !== undefined && !isValidIsoTimestamp(entry.expireAt)) {
      throw new Error(`Invalid expireAt for featured item ${id}`)
    }

    validated.push({
      id,
      pluginId,
      tagline,
      ...(eyebrow !== undefined ? { eyebrow } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(entry.coverImage !== undefined ? { coverImage: entry.coverImage.trim() } : {}),
      ...(entry.schoolId !== undefined ? { schoolId: entry.schoolId.trim() } : {}),
      ...(entry.startsAt !== undefined ? { startsAt: entry.startsAt.trim() } : {}),
      ...(entry.expireAt !== undefined ? { expireAt: entry.expireAt.trim() } : {}),
    })
  }
  return validated
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

export function validateMarketplaceStatsIndex(input: unknown): MarketplaceStatsIndex {
  if (!isPlainRecord(input)) throw new Error("Plugin market stats must be an object")
  if (
    input.schemaVersion !== 1 ||
    typeof input.updatedAt !== "string" ||
    input.updatedAt.trim().length === 0 ||
    !isPlainRecord(input.plugins)
  ) {
    throw new Error("Unsupported plugin market stats")
  }
  if (
    input.lastCompletedDay !== undefined &&
    (typeof input.lastCompletedDay !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.lastCompletedDay))
  ) {
    throw new Error("Invalid plugin market stats lastCompletedDay")
  }
  const plugins: Record<string, MarketplacePluginStats> = {}
  for (const [id, rawEntry] of Object.entries(input.plugins)) {
    if (
      !id.trim() ||
      !isPlainRecord(rawEntry) ||
      !isNonNegativeSafeInt(rawEntry.downloadsTotal) ||
      !isNonNegativeSafeInt(rawEntry.downloads7d) ||
      !isNonNegativeSafeInt(rawEntry.downloads30d)
    ) {
      throw new Error(`Invalid stats entry for plugin ${id}`)
    }
    plugins[id] = {
      downloadsTotal: rawEntry.downloadsTotal,
      downloads7d: rawEntry.downloads7d,
      downloads30d: rawEntry.downloads30d,
    }
  }
  return {
    schemaVersion: 1,
    updatedAt: input.updatedAt,
    ...(typeof input.lastCompletedDay === "string"
      ? { lastCompletedDay: input.lastCompletedDay }
      : {}),
    plugins,
  }
}

export function loadCachedPluginMarketStats(
  indexUrl: string,
  cache: MarketCacheStorage | null | undefined = defaultMarketCache()
): MarketplaceStatsIndex | undefined {
  if (!cache) return undefined
  try {
    const cached = cache.getItem(`${MARKET_STATS_CACHE_PREFIX}${encodeURIComponent(indexUrl)}`)
    return cached ? validateMarketplaceStatsIndex(JSON.parse(cached)) : undefined
  } catch {
    return undefined
  }
}

/**
 * Best-effort loader for companion marketplace download stats.
 * Returns cached stats or `undefined` when unavailable so stats never block the marketplace.
 */
export async function loadPluginMarketStats(
  indexUrl: string,
  options: LoadPluginMarketOptions = {}
): Promise<MarketplaceStatsIndex | undefined> {
  const cache = options.cache === undefined ? defaultMarketCache() : options.cache
  const statsUrl = resolveMarketStatsUrl(indexUrl)
  if (!statsUrl) return undefined
  try {
    const response = await fetch(statsUrl, { cache: "no-store" })
    if (!response.ok) {
      return loadCachedPluginMarketStats(indexUrl, cache)
    }
    const stats = validateMarketplaceStatsIndex(await response.json())
    try {
      cache?.setItem(
        `${MARKET_STATS_CACHE_PREFIX}${encodeURIComponent(indexUrl)}`,
        JSON.stringify(stats)
      )
    } catch {
      // Cache quota errors are non-fatal.
    }
    return stats
  } catch {
    return loadCachedPluginMarketStats(indexUrl, cache)
  }
}
