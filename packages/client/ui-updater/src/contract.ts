export type UpdateChannel = "stable" | "beta" | "canary"

export interface UpdateMirror {
  readonly label: string
  readonly value: string
}

export interface UpdateApkVariant {
  readonly versionCode: number
  readonly downloadUrl: string
  /** SHA-256 (lowercase hex) of this signed ABI split. */
  readonly checksum: string
}

export interface UpdateManifestEntry {
  readonly webVersion?: string
  readonly webDownloadUrl?: string
  /** SHA-256 (lowercase hex) of the web bundle zip. */
  readonly webChecksum?: string
  /** Universal APK fields retained for updaters in already-deployed shells. */
  readonly apkVersionCode?: number
  readonly apkDownloadUrl?: string
  /** SHA-256 (lowercase hex) of the signed universal APK. */
  readonly apkChecksum?: string
  readonly apkVariants?: Partial<Record<"arm64-v8a" | "armeabi-v7a", UpdateApkVariant>>
  readonly minApkVersionCode?: number
  readonly minHarmonyVersionCode?: number
  readonly releaseUrl?: string
  readonly body?: string
}

export interface UpdateManifest extends UpdateManifestEntry {
  readonly channels?: Partial<Record<UpdateChannel, UpdateManifestEntry>>
}

export interface UpdateInfo {
  readonly available: boolean
  readonly version: string
  readonly downloadUrl: string
  readonly webChecksum: string
  readonly body: string
  readonly apkUpdateAvailable: boolean
  readonly apkDownloadUrl: string
  readonly apkChecksum: string
  readonly shellUpdateRequired: boolean
  readonly releaseUrl: string
}

export interface UpdateCheckOptions {
  readonly automatic?: boolean
  readonly mirror?: string
  readonly channel?: UpdateChannel
}

export interface HarmonyInstallerInfo {
  readonly status:
    "ready" | "missing" | "unavailable" | "unknown" | "unsupported" | "disabled" | "denied"
  readonly enabled: boolean
  readonly permission: "unknown" | "granted" | "denied"
  readonly diagnostic?: string
  readonly version: string
  readonly builtinVersion: string
}

export type HapRequest = { mode: "test" } | { mode: "update"; info: UpdateInfo }
export type HapAction = "save" | "install"
export interface HapResult {
  readonly status:
    | "installed"
    | "saved"
    | "cancelled"
    | "unavailable"
    | "launchFailed"
    | "unconfirmed"
    | "failed"
    | "downloadFailed"
    | "invalidAsset"
    | "missingAsset"
    | "saveFailed"
    | "busy"
    | "noUpdate"
  readonly message?: string
}

export interface PluginUpdateService {
  setHarmonyInstallerEnabled(enabled: boolean): Promise<HarmonyInstallerInfo>
  getHarmonyInstallerInfo(): Promise<HarmonyInstallerInfo>
  deliverHap(
    request: HapRequest,
    action: HapAction,
    onProgress: (percent: number) => void
  ): Promise<HapResult>
  getMirrors(): readonly UpdateMirror[]
  checkForUpdate(options?: UpdateCheckOptions): Promise<UpdateInfo>
  downloadAndApply(info: UpdateInfo, onProgress?: (percent: number) => void): Promise<void>
  applyAndRestart(): Promise<void>
  resetToBuiltin(): Promise<void>
  openApkDownload(url: string): void
  downloadApkInApp(info: UpdateInfo, onProgress?: (percent: number) => void): Promise<void>
  installDownloadedApk(): Promise<void>
  clearApkCache(): Promise<void>
}

import "@orahako/sdk"

declare module "@orahako/sdk" {
  interface OrahakoServiceMap {
    updater: PluginUpdateService
  }
}
