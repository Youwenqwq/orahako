import { clean, compare, gt, prerelease, valid } from "semver"
import {
  getHostPlatform,
  getNativeHostBridge,
  invokeNativeCapability,
  isNativeHost,
  NativeCompanion,
  onNativeCapabilityEvent,
  type PluginKeyValueStorage,
  type PluginNativeService,
} from "@orahako/sdk"
import type {
  NativePackageAction,
  NativePackageDeliveryResult,
  NativePackageUpdate,
  PluginUpdateService,
  UpdateApkVariant,
  UpdateChannel,
  UpdateCheckOptions,
  UpdateInfo,
  UpdateManifest,
  UpdateManifestEntry,
  UpdateMirror,
} from "./contract"

const DEFAULT_CHECK_COOLDOWN_MS = 30 * 60 * 1000
const DEFAULT_CHECK_COOLDOWN_KEY = "update-last-check"
export const DEFAULT_MIRRORS: readonly UpdateMirror[] = [{ label: "Direct", value: "" }]

export const EMPTY_UPDATE: UpdateInfo = {
  available: false,
  version: "",
  downloadUrl: "",
  webChecksum: "",
  body: "",
  nativePackage: null,
  shellUpdateRequired: false,
  releaseUrl: "",
}

export interface ConfiguredUpdateOptions {
  /** Endpoint URL serving the release manifest JSON; omit/empty disables remote checks. */
  readonly manifestUrl?: string
  /** Installed application version used for web-bundle comparisons. */
  readonly currentVersion: string
  /** Mirror presets exposed to UI controls; defaults to direct download only. */
  readonly mirrors?: readonly UpdateMirror[]
  /** Asset origins that may be prefixed with a mirror; empty disables mirroring on URLs. */
  readonly mirrorableOrigins?: readonly string[]
  readonly checkCooldownMs?: number
  readonly checkCooldownStorageKey?: string
  readonly storage?: PluginKeyValueStorage
  readonly native?: Pick<PluginNativeService, "isNative" | "capabilities"> & {
    readonly platform?: PluginNativeService["platform"]
  }
  /** Android ABI priority list; failures retain compatibility with older shells. */
  readonly getSupportedAbis?: () => Promise<readonly string[]>
  readonly now?: () => number
}

interface UpdateCandidate extends UpdateManifestEntry {
  readonly webVersion: string
  readonly normalizedVersion: string
}

function normalizeVersion(version: string): string | null {
  const trimmed = version.trim()
  return valid(trimmed) ?? clean(trimmed) ?? null
}

const CHANNEL_RANK: Readonly<Record<UpdateChannel, number>> = {
  stable: 0,
  beta: 1,
  canary: 2,
}

export function getVersionChannel(version: string): UpdateChannel {
  const pre = prerelease(version)
  if (!pre || pre.length === 0) return "stable"
  const tag = String(pre[0]).toLowerCase()
  if (tag === "beta" || tag === "rc") return "beta"
  return "canary"
}

function isAllowedTarget(version: string, channel: UpdateChannel): boolean {
  return CHANNEL_RANK[getVersionChannel(version)] <= CHANNEL_RANK[channel]
}

/** Compare two semver strings. Returns true when target > current for the channel. */
export function isNewer(
  current: string,
  target: string,
  channel: UpdateChannel = "stable"
): boolean {
  const currentVersion = normalizeVersion(current)
  const targetVersion = normalizeVersion(target)
  if (!currentVersion || !targetVersion) return false
  if (!isAllowedTarget(targetVersion, channel)) return false
  return gt(targetVersion, currentVersion)
}

function toTopLevelEntry(data: UpdateManifest): UpdateManifestEntry {
  return {
    ...(data.webVersion !== undefined ? { webVersion: data.webVersion } : {}),
    ...(data.webDownloadUrl !== undefined ? { webDownloadUrl: data.webDownloadUrl } : {}),
    ...(data.webChecksum !== undefined ? { webChecksum: data.webChecksum } : {}),
    ...(data.apkVersionCode !== undefined ? { apkVersionCode: data.apkVersionCode } : {}),
    ...(data.apkDownloadUrl !== undefined ? { apkDownloadUrl: data.apkDownloadUrl } : {}),
    ...(data.apkChecksum !== undefined ? { apkChecksum: data.apkChecksum } : {}),
    ...(data.hapDownloadUrl !== undefined ? { hapDownloadUrl: data.hapDownloadUrl } : {}),
    ...(data.hapChecksum !== undefined ? { hapChecksum: data.hapChecksum } : {}),
    ...(data.apkVariants !== undefined ? { apkVariants: data.apkVariants } : {}),
    ...(data.minApkVersionCode !== undefined ? { minApkVersionCode: data.minApkVersionCode } : {}),
    ...(data.minHarmonyVersionCode !== undefined
      ? { minHarmonyVersionCode: data.minHarmonyVersionCode }
      : {}),
    ...(data.releaseUrl !== undefined ? { releaseUrl: data.releaseUrl } : {}),
    ...(data.body !== undefined ? { body: data.body } : {}),
  }
}

function getChannelCandidates(data: UpdateManifest, channel: UpdateChannel): UpdateCandidate[] {
  const topLevel = toTopLevelEntry(data)
  const stable = data.channels?.stable ? { ...topLevel, ...data.channels.stable } : topLevel
  const entries =
    channel === "stable"
      ? [stable]
      : channel === "beta"
        ? [stable, data.channels?.beta]
        : [stable, data.channels?.beta, data.channels?.canary]

  return entries.flatMap((entry) => {
    if (!entry?.webVersion) return []
    const normalizedVersion = normalizeVersion(entry.webVersion)
    if (!normalizedVersion || !isAllowedTarget(normalizedVersion, channel)) {
      return []
    }
    return [{ ...entry, webVersion: entry.webVersion, normalizedVersion }]
  })
}

function getHighestVersionCandidate(
  candidates: readonly UpdateCandidate[]
): UpdateCandidate | undefined {
  const sorted = [...candidates].sort((a, b) => compare(a.normalizedVersion, b.normalizedVersion))
  return sorted[sorted.length - 1]
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

function readUniversalApk(candidate: UpdateCandidate): UpdateApkVariant | null {
  const hasMetadata =
    candidate.apkVersionCode !== undefined ||
    candidate.apkDownloadUrl !== undefined ||
    candidate.apkChecksum !== undefined
  if (!hasMetadata) return null

  const versionCode = candidate.apkVersionCode
  const downloadUrl = candidate.apkDownloadUrl?.trim() ?? ""
  const checksum = candidate.apkChecksum ?? ""
  if (
    typeof versionCode !== "number" ||
    !Number.isInteger(versionCode) ||
    versionCode <= 0 ||
    !downloadUrl ||
    !isSha256(checksum)
  ) {
    throw new Error("Release manifest has incomplete universal APK metadata")
  }
  return { versionCode, downloadUrl, checksum }
}

function resolveApk(
  candidate: UpdateCandidate,
  supportedAbis: readonly string[] | null
): UpdateApkVariant | null {
  const universal = readUniversalApk(candidate)
  const variants = candidate.apkVariants
  if (variants === undefined) return universal
  if (variants === null || typeof variants !== "object" || Array.isArray(variants)) {
    throw new Error("Release manifest has invalid APK variant metadata")
  }

  // Older Android shells do not expose getSupportedAbis. Their existing
  // updater contract is kept safe by the universal artifact.
  if (supportedAbis === null) {
    if (!universal) throw new Error("Release manifest missing universal APK metadata")
    return universal
  }

  for (const abi of supportedAbis) {
    const variant = variants[abi as keyof typeof variants]
    if (variant === undefined) continue
    if (
      variant === null ||
      typeof variant !== "object" ||
      !Number.isInteger(variant.versionCode) ||
      variant.versionCode <= 0 ||
      !variant.downloadUrl?.trim() ||
      !isSha256(variant.checksum)
    ) {
      throw new Error(`Release manifest has incomplete ${abi} APK metadata`)
    }
    return {
      versionCode: variant.versionCode,
      downloadUrl: variant.downloadUrl.trim(),
      checksum: variant.checksum,
    }
  }

  throw new Error("No APK variant supports this device ABI")
}

export class ConfiguredUpdateService implements PluginUpdateService {
  private readonly manifestUrl: string | null
  private readonly currentVersion: string
  private readonly mirrors: readonly UpdateMirror[]
  private readonly mirrorableOrigins: ReadonlySet<string>
  private readonly checkCooldownMs: number
  private readonly checkCooldownStorageKey: string
  private readonly storage: PluginKeyValueStorage | undefined
  private readonly native:
    | (Pick<PluginNativeService, "isNative" | "capabilities"> & {
        readonly platform?: PluginNativeService["platform"]
      })
    | undefined
  private readonly getSupportedAbis: () => Promise<readonly string[]>
  private readonly memory = new Map<string, string>()
  private readonly now: () => number
  private lastDownloadedPackage: { path: string; package: NativePackageUpdate } | null = null
  private disposed = false

  constructor({
    manifestUrl,
    currentVersion,
    mirrors = DEFAULT_MIRRORS,
    mirrorableOrigins = [],
    checkCooldownMs = DEFAULT_CHECK_COOLDOWN_MS,
    checkCooldownStorageKey = DEFAULT_CHECK_COOLDOWN_KEY,
    storage,
    native,
    getSupportedAbis = async () => (await NativeCompanion.getSupportedAbis()).supportedAbis,
    now = () => Date.now(),
  }: ConfiguredUpdateOptions) {
    const trimmedUrl = manifestUrl?.trim() ?? ""
    this.manifestUrl = trimmedUrl.length > 0 ? trimmedUrl : null
    this.currentVersion = currentVersion
    this.mirrors = mirrors.length > 0 ? mirrors : DEFAULT_MIRRORS
    this.mirrorableOrigins = new Set(
      mirrorableOrigins.map((origin) => origin.trim().replace(/\/+$/, "")).filter(Boolean)
    )
    this.checkCooldownMs = checkCooldownMs
    this.checkCooldownStorageKey = checkCooldownStorageKey
    this.storage = storage
    this.native = native
    this.getSupportedAbis = getSupportedAbis
    this.now = now
  }

  getMirrors(): readonly UpdateMirror[] {
    return this.mirrors
  }

  async checkForUpdate(options: UpdateCheckOptions = {}): Promise<UpdateInfo> {
    if (!this.manifestUrl || this.disposed) {
      return EMPTY_UPDATE
    }

    const automatic = options.automatic ?? false
    const channel = options.channel ?? "stable"
    const mirror = options.mirror?.trim() ?? ""
    const cooldownKey = `${this.checkCooldownStorageKey}:${channel}`

    if (automatic) {
      const last = await this.read(cooldownKey)
      if (last && this.now() - Number(last) < this.checkCooldownMs) {
        return EMPTY_UPDATE
      }
    }

    const manifestRequestUrl = this.withMirror(mirror, this.manifestUrl)

    try {
      const res = await fetch(manifestRequestUrl)
      if (res.status === 403) throw new Error("RATE_LIMIT")
      if (!res.ok) throw new Error(`HTTP ${res.status}`)

      const data = (await res.json()) as UpdateManifest
      const candidates = getChannelCandidates(data, channel)
      if (candidates.length === 0) return EMPTY_UPDATE

      if (automatic) {
        await this.write(cooldownKey, String(this.now()))
      }

      const webUpdateCandidate = getHighestVersionCandidate(
        candidates.filter((candidate) =>
          isNewer(this.currentVersion, candidate.webVersion, channel)
        )
      )
      const displayCandidate = webUpdateCandidate ?? getHighestVersionCandidate(candidates)
      if (!displayCandidate) return EMPTY_UPDATE

      let available = Boolean(webUpdateCandidate)
      let version = displayCandidate.webVersion
      let body = displayCandidate.body ?? ""
      let nativePackage: NativePackageUpdate | null = null
      let shellUpdateRequired = false
      let releaseUrl = displayCandidate.releaseUrl?.trim() ?? ""
      const downloadUrl = displayCandidate.webDownloadUrl
        ? this.withMirror(mirror, displayCandidate.webDownloadUrl)
        : ""
      const webChecksum = displayCandidate.webChecksum ?? ""

      if (this.isApkUpdatePlatform()) {
        const installedBuild = await this.getInstalledBuild()
        const requiredApkCode = webUpdateCandidate
          ? (webUpdateCandidate.minApkVersionCode ?? webUpdateCandidate.apkVersionCode ?? 0)
          : Infinity
        const blockedByShellGate =
          Boolean(webUpdateCandidate) && (installedBuild < 0 || installedBuild < requiredApkCode)
        const shouldLookupApk =
          blockedByShellGate || (installedBuild >= 0 && installedBuild < requiredApkCode)
        const apkCandidate = shouldLookupApk
          ? await this.getApkUpdateCandidate(candidates, installedBuild)
          : undefined
        if (apkCandidate) {
          version = apkCandidate.webVersion
          body = apkCandidate.body ?? ""
          shellUpdateRequired = true
          available = false
          nativePackage = {
            kind: "apk",
            downloadUrl: this.withMirror(mirror, apkCandidate.apkDownloadUrl!),
            checksum: apkCandidate.apkChecksum!,
          }
          releaseUrl = apkCandidate.releaseUrl?.trim() ?? releaseUrl
        } else if (blockedByShellGate) {
          shellUpdateRequired = true
          available = false
        }
      } else if (this.isHarmonyUpdatePlatform()) {
        const installedBuild = await this.getInstalledBuild()
        const requiredHarmonyCode = webUpdateCandidate
          ? (webUpdateCandidate.minHarmonyVersionCode ?? 0)
          : Infinity
        const blockedByShellGate =
          Boolean(webUpdateCandidate) &&
          (installedBuild < 0 || installedBuild < requiredHarmonyCode)
        const shouldLookupHarmony =
          blockedByShellGate || (installedBuild >= 0 && installedBuild < requiredHarmonyCode)
        const harmonyCandidate = shouldLookupHarmony
          ? this.getHarmonyShellUpdateCandidate(candidates, installedBuild)
          : undefined
        if (harmonyCandidate) {
          version = harmonyCandidate.webVersion
          body = harmonyCandidate.body ?? ""
          shellUpdateRequired = true
          available = false
          releaseUrl = harmonyCandidate.releaseUrl?.trim() ?? ""
          const hapDownloadUrl = harmonyCandidate.hapDownloadUrl?.trim()
          nativePackage =
            hapDownloadUrl && isSha256(harmonyCandidate.hapChecksum ?? "")
              ? {
                  kind: "hap",
                  downloadUrl: this.withMirror(mirror, hapDownloadUrl),
                  checksum: harmonyCandidate.hapChecksum!,
                  fileName: `app-harmony-${harmonyCandidate.webVersion}-unsigned.hap`,
                  mimeType: "openharmony.hap",
                }
              : null
        } else if (blockedByShellGate) {
          shellUpdateRequired = true
          available = false
        }
      }

      return {
        available,
        version,
        downloadUrl,
        webChecksum,
        body,
        nativePackage,
        shellUpdateRequired,
        releaseUrl,
      }
    } catch (error) {
      if (automatic) return EMPTY_UPDATE
      throw error
    }
  }

  private invokeOta<T = void>(method: string, payload?: Record<string, unknown>): Promise<T> {
    return this.native
      ? this.native.capabilities.invoke<T>("native.ota", method, payload)
      : invokeNativeCapability<T>("native.ota", method, payload)
  }

  async notifyAppReady(): Promise<void> {
    await this.invokeOta("notifyAppReady")
  }

  async downloadAndApply(info: UpdateInfo, onProgress?: (percent: number) => void): Promise<void> {
    if (!info.webChecksum) throw new Error("Release manifest missing web checksum")
    const listener = await onNativeCapabilityEvent<{ percent: number }>(
      "native.ota",
      "downloadProgress",
      (data) => onProgress?.(data.percent)
    )
    try {
      const bundle = await this.invokeOta<{ id: string }>("download", {
        url: info.downloadUrl,
        version: info.version,
        sha256: info.webChecksum,
      })
      await this.invokeOta("setNext", { id: bundle.id })
    } finally {
      await listener.remove()
    }
  }

  async applyAndRestart(): Promise<void> {
    await this.invokeOta("reload")
  }

  async resetToBuiltin(): Promise<void> {
    await this.invokeOta("reset")
  }

  getNativePackageActions(): readonly NativePackageAction[] {
    if (this.disposed || !this.isNativePlatform()) return []

    const capabilities = this.native?.capabilities ?? getNativeHostBridge().capabilities
    const listCapabilities =
      "list" in capabilities && typeof capabilities.list === "function"
        ? capabilities.list
        : undefined
    if (this.isApkUpdatePlatform() && !this.native && !listCapabilities) {
      return ["install"]
    }
    const methods =
      listCapabilities?.().find(({ id }: { id: string }) => id === "native.files")?.methods ?? []

    if (this.isApkUpdatePlatform()) {
      return methods.includes("downloadApk") && methods.includes("installApk") ? ["install"] : []
    }
    if (this.isHarmonyUpdatePlatform() && methods.includes("downloadFile")) {
      return [
        ...(methods.includes("openFile") ? (["open"] as const) : []),
        ...(methods.includes("exportFile") ? (["save"] as const) : []),
      ]
    }
    return []
  }

  async downloadNativePackage(
    info: UpdateInfo,
    onProgress?: (percent: number) => void
  ): Promise<void> {
    const nativePackage = info.nativePackage
    if (!nativePackage?.downloadUrl) throw new Error("No native package download URL")
    if (!nativePackage.checksum) throw new Error("Release manifest missing native package checksum")

    const listener = await onNativeCapabilityEvent<{ percent: number }>(
      "native.files",
      "downloadProgress",
      (data) => onProgress?.(data.percent)
    )

    try {
      const result =
        nativePackage.kind === "apk"
          ? await this.invokeFile<{ path: string }>("downloadApk", {
              url: nativePackage.downloadUrl,
              sha256: nativePackage.checksum,
            })
          : await this.invokeFile<{ path: string }>("downloadFile", {
              url: nativePackage.downloadUrl,
              sha256: nativePackage.checksum,
              fileName: nativePackage.fileName,
            })
      this.lastDownloadedPackage = { path: result.path, package: nativePackage }
    } finally {
      await listener.remove()
    }
  }

  async deliverNativePackage(action: NativePackageAction): Promise<NativePackageDeliveryResult> {
    if (!this.lastDownloadedPackage) throw new Error("No native package downloaded")
    const { path, package: nativePackage } = this.lastDownloadedPackage

    if (action === "install") {
      await this.invokeFile("installApk", { path })
      return { completed: true }
    }
    if (action === "open") {
      await this.invokeFile("openFile", { path, mimeType: nativePackage.mimeType })
      return { completed: true }
    }
    const result = await this.invokeFile<{ saved?: boolean } | undefined>("exportFile", {
      path,
      fileName: nativePackage.fileName,
    })
    return { completed: Boolean(result?.saved) }
  }

  async clearNativePackageCache(): Promise<void> {
    await this.invokeFile("clearDirectory")
    this.lastDownloadedPackage = null
  }

  dispose(): void {
    this.disposed = true
    this.lastDownloadedPackage = null
  }

  private invokeFile<T = void>(method: string, payload?: Record<string, unknown>): Promise<T> {
    return this.native
      ? this.native.capabilities.invoke<T>("native.files", method, payload)
      : invokeNativeCapability<T>("native.files", method, payload)
  }

  private isNativePlatform(): boolean {
    return this.native ? this.native.isNative : isNativeHost()
  }

  private isApkUpdatePlatform(): boolean {
    if (!this.isNativePlatform()) return false
    const platform = this.native?.platform ?? (this.native ? undefined : getHostPlatform())
    return platform === undefined || platform === "android"
  }

  private isHarmonyUpdatePlatform(): boolean {
    if (!this.isNativePlatform()) return false
    const platform = this.native?.platform ?? (this.native ? undefined : getHostPlatform())
    return platform === "harmony"
  }

  private withMirror(prefix: string, url: string): string {
    if (!prefix || !this.isMirrorable(url)) return url
    return `${prefix}${url}`
  }

  private isMirrorable(url: string): boolean {
    if (this.mirrorableOrigins.size === 0) return false
    try {
      return this.mirrorableOrigins.has(new URL(url).origin)
    } catch {
      return false
    }
  }

  private async getInstalledBuild(): Promise<number> {
    try {
      const installed = await getNativeHostBridge().app?.getInfo()
      const build = Number(installed?.build)
      return Number.isFinite(build) && build >= 0 ? build : -1
    } catch {
      return -1
    }
  }

  private async getApkUpdateCandidate(
    candidates: readonly UpdateCandidate[],
    installedBuild: number
  ): Promise<UpdateCandidate | undefined> {
    let supportedAbis: readonly string[] | null
    try {
      supportedAbis = await this.getSupportedAbis()
    } catch {
      supportedAbis = null
    }

    const sorted = candidates
      .flatMap((candidate) => {
        try {
          const apk = resolveApk(candidate, supportedAbis)
          if (!apk || apk.versionCode <= installedBuild) return []
          return [
            {
              ...candidate,
              apkVersionCode: apk.versionCode,
              apkDownloadUrl: apk.downloadUrl,
              apkChecksum: apk.checksum,
            },
          ]
        } catch {
          // Skip individual malformed or ABI-incompatible candidates instead of failing the whole check.
          return []
        }
      })
      .sort((a, b) => (a.apkVersionCode ?? 0) - (b.apkVersionCode ?? 0))
    return sorted[sorted.length - 1]
  }

  private getHarmonyShellUpdateCandidate(
    candidates: readonly UpdateCandidate[],
    installedBuild: number
  ): UpdateCandidate | undefined {
    const sorted = candidates
      .filter(
        (candidate) =>
          typeof candidate.minHarmonyVersionCode === "number" &&
          Number.isInteger(candidate.minHarmonyVersionCode) &&
          candidate.minHarmonyVersionCode > installedBuild
      )
      .sort((a, b) => {
        const codeDiff = (a.minHarmonyVersionCode ?? 0) - (b.minHarmonyVersionCode ?? 0)
        return codeDiff !== 0 ? codeDiff : compare(a.normalizedVersion, b.normalizedVersion)
      })
    return sorted[sorted.length - 1]
  }

  private async read(key: string): Promise<string | null> {
    const inMemory = this.memory.get(key)
    if (inMemory !== undefined) return inMemory
    try {
      const stored = await this.storage?.getItem(key)
      if (stored !== null && stored !== undefined) {
        this.memory.set(key, stored)
        return stored
      }
    } catch {
      // Fall back to in-memory cooldown map.
    }
    return null
  }

  private async write(key: string, value: string): Promise<void> {
    this.memory.set(key, value)
    try {
      await this.storage?.setItem(key, value)
    } catch {
      // In-memory state still prevents duplicate automatic checks in this session.
    }
  }
}
