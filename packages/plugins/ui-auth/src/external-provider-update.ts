import type {
  ProviderRegistryService,
  ProviderRuntimeService,
  SessionService,
} from "@orahako/academic-sdk"
import {
  createObservableSource,
  findAvailableUpdates,
  getHostPlatform,
  loadPluginMarket,
  type MarketplaceIndex,
  type ObservableSource,
  type PluginManifest,
  type PluginPackageRuntime,
} from "@orahako/sdk"

const PROVIDER_PLUGIN_SUFFIX = ".provider"
const PROVIDER_KIND = "provider"

export type ExternalProviderUpdateStatus =
  "idle" | "checking" | "up-to-date" | "available" | "updating" | "error"

export interface ExternalProviderUpdateSnapshot {
  readonly visible: boolean
  readonly pluginId: string | null
  readonly pluginName: string | null
  readonly installedVersion: string | null
  readonly latestVersion: string | null
  readonly status: ExternalProviderUpdateStatus
}

export type ExternalProviderUpdateCheckOutcome =
  | { readonly kind: "available"; readonly version: string }
  | { readonly kind: "up-to-date" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error"; readonly error: unknown }

export type ExternalProviderUpdateApplyOutcome =
  | { readonly kind: "updated"; readonly version: string }
  | { readonly kind: "up-to-date" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error"; readonly error: unknown }

export interface ExternalProviderUpdateController {
  readonly state: ObservableSource<ExternalProviderUpdateSnapshot>
  readonly checkForUpdate: () => Promise<ExternalProviderUpdateCheckOutcome>
  readonly applyUpdate: () => Promise<ExternalProviderUpdateApplyOutcome>
  readonly dispose: () => void
}

interface PendingProviderUpdate {
  readonly pluginId: string
  readonly pluginName: string
  readonly version: string
  readonly zipUrl: string
  readonly sha256: string
  readonly marketUrl: string
}

const EMPTY_SNAPSHOT: ExternalProviderUpdateSnapshot = {
  visible: false,
  pluginId: null,
  pluginName: null,
  installedVersion: null,
  latestVersion: null,
  status: "idle",
}

function resolveMarketUrl(packageRuntime: PluginPackageRuntime | undefined): string | undefined {
  if (!packageRuntime) return undefined
  const pref = packageRuntime.preferenceState?.getSnapshot()
  const marketEnabled = pref?.marketEnabled ?? packageRuntime.getMarketEnabled?.() ?? false
  if (!marketEnabled) return undefined
  const customUrl = pref?.customMarketUrl ?? packageRuntime.getCustomMarketUrl?.() ?? ""
  const url = customUrl.trim() || packageRuntime.marketUrl?.()?.trim() || ""
  return url || undefined
}

function matchInstalledExternalProvider(
  installed: readonly { readonly manifest: PluginManifest }[],
  schoolId: string | null
): PluginManifest | undefined {
  if (!schoolId) return undefined
  const suffixedId = `${schoolId}${PROVIDER_PLUGIN_SUFFIX}`
  return installed.find(
    ({ manifest }) =>
      manifest.kind === PROVIDER_KIND && (manifest.id === suffixedId || manifest.id === schoolId)
  )?.manifest
}

export function createExternalProviderUpdateController(options: {
  readonly packageRuntime?: PluginPackageRuntime
  readonly session: SessionService
  readonly provider: ProviderRuntimeService
  readonly providers: ProviderRegistryService
}): ExternalProviderUpdateController {
  const { packageRuntime, session, provider, providers } = options
  const state = createObservableSource<ExternalProviderUpdateSnapshot>(EMPTY_SNAPSHOT)

  let disposed = false
  let syncGeneration = 0
  let actionGeneration = 0
  let pendingUpdate: PendingProviderUpdate | null = null

  const activeSchoolId = (): string | null =>
    session.getSnapshot().activeSchoolId ?? provider.getSnapshot().schoolId ?? null

  const resetToHidden = (): void => {
    pendingUpdate = null
    const prev = state.getSnapshot()
    if (!prev.visible && prev.pluginId === null && prev.status === "idle") return
    state.set(EMPTY_SNAPSHOT)
  }

  const refreshInstalled = async (): Promise<void> => {
    if (disposed) return
    const marketUrl = resolveMarketUrl(packageRuntime)
    const schoolId = activeSchoolId()
    if (!packageRuntime?.listInstalled || !marketUrl || !schoolId) {
      resetToHidden()
      return
    }

    const generation = ++syncGeneration
    try {
      const installed = await packageRuntime.listInstalled()
      if (disposed || generation !== syncGeneration) return
      const manifest = matchInstalledExternalProvider(installed, schoolId)
      if (!manifest) {
        resetToHidden()
        return
      }

      const prev = state.getSnapshot()
      const sameTarget = prev.pluginId === manifest.id && prev.installedVersion === manifest.version
      if (!sameTarget) {
        pendingUpdate = null
      }
      state.set({
        visible: true,
        pluginId: manifest.id,
        pluginName: manifest.name,
        installedVersion: manifest.version,
        latestVersion: sameTarget ? prev.latestVersion : null,
        status: sameTarget ? prev.status : "idle",
      })
    } catch {
      if (disposed || generation !== syncGeneration) return
      resetToHidden()
    }
  }

  const checkForUpdate = async (): Promise<ExternalProviderUpdateCheckOutcome> => {
    const marketUrl = resolveMarketUrl(packageRuntime)
    const current = state.getSnapshot()
    if (
      disposed ||
      !packageRuntime ||
      !marketUrl ||
      !current.visible ||
      !current.pluginId ||
      !current.installedVersion
    ) {
      return { kind: "unavailable" }
    }

    const generation = ++actionGeneration
    state.set({ ...current, status: "checking" })
    try {
      const { index } = await loadPluginMarket(marketUrl)
      if (disposed || generation !== actionGeneration) return { kind: "unavailable" }

      const updates = findAvailableUpdates(
        index,
        [{ id: current.pluginId, version: current.installedVersion }],
        packageRuntime.appVersion?.() ?? "0.0.0",
        getHostPlatform(),
        packageRuntime.nativeCapabilities()
      )
      const matched = updates.find((entry) => entry.plugin.id === current.pluginId)
      if (matched) {
        pendingUpdate = {
          pluginId: current.pluginId,
          pluginName: matched.plugin.name,
          version: matched.release.version,
          zipUrl: matched.release.zipUrl,
          sha256: matched.release.sha256,
          marketUrl,
        }
        state.set({
          ...state.getSnapshot(),
          latestVersion: matched.release.version,
          status: "available",
        })
        return { kind: "available", version: matched.release.version }
      }

      pendingUpdate = null
      state.set({
        ...state.getSnapshot(),
        latestVersion: null,
        status: "up-to-date",
      })
      return { kind: "up-to-date" }
    } catch (error) {
      if (disposed || generation !== actionGeneration) return { kind: "unavailable" }
      state.set({ ...state.getSnapshot(), status: "error" })
      return { kind: "error", error }
    }
  }

  const applyUpdate = async (): Promise<ExternalProviderUpdateApplyOutcome> => {
    if (disposed || !packageRuntime) return { kind: "unavailable" }

    if (!pendingUpdate || pendingUpdate.pluginId !== state.getSnapshot().pluginId) {
      const checkResult = await checkForUpdate()
      if (checkResult.kind !== "available") {
        return checkResult
      }
    }

    const target = pendingUpdate
    if (!target || disposed) return { kind: "unavailable" }

    const generation = ++actionGeneration
    state.set({ ...state.getSnapshot(), status: "updating" })
    try {
      const installed = await packageRuntime.installFromUrl(
        new URL(target.zipUrl, target.marketUrl).toString(),
        target.sha256,
        { id: target.pluginId, version: target.version, label: target.pluginName }
      )
      if (disposed || generation !== actionGeneration) return { kind: "unavailable" }
      if (installed.version !== target.version) {
        throw new Error(
          `Provider update version mismatch: expected ${target.version}, landed ${installed.version}`
        )
      }

      pendingUpdate = null
      state.set({
        ...state.getSnapshot(),
        installedVersion: installed.version,
        latestVersion: null,
        status: "up-to-date",
      })
      await provider.initialize().catch(() => {})
      return { kind: "updated", version: installed.version }
    } catch (error) {
      if (disposed || generation !== actionGeneration) return { kind: "unavailable" }
      state.set({ ...state.getSnapshot(), status: "error" })
      return { kind: "error", error }
    }
  }

  const unsubSession = session.state.subscribe(() => void refreshInstalled())
  const unsubProvider = provider.state.subscribe(() => void refreshInstalled())
  const unsubProviders = providers.subscribe(() => void refreshInstalled())
  const unsubPreference = packageRuntime?.preferenceState?.subscribe(() => void refreshInstalled())

  void refreshInstalled()

  return {
    state,
    checkForUpdate,
    applyUpdate,
    dispose() {
      disposed = true
      syncGeneration += 1
      actionGeneration += 1
      pendingUpdate = null
      unsubSession()
      unsubProvider()
      unsubProviders()
      unsubPreference?.()
    },
  }
}
