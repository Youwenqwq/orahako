import type { PluginAnalyticsService } from "@orahako/ui-analytics"
import {
  createObservableSource,
  definePlugin,
  loadPluginMarket,
  PLUGIN_API_VERSION,
  type MarketplacePlugin,
  type PluginConfig,
  type PluginManifest,
  type PluginPackageRuntime,
} from "@orahako/sdk"
import "./slots"
export type { OnboardingSchoolFooterOwner, OnboardingStepOwner } from "./slots"
import { OnboardingDebugPanel } from "./debug-panel"
import {
  onboardingDictionary,
  onboardingStore,
  type OnboardingDictionary,
  type OnboardingState,
  type OnboardingStoreInstance,
} from "./store"
import {
  ONBOARDING_COMPLETING_EVENT,
  OnboardingWizard,
  onboardingWizardChildren,
  type OnboardingSchoolChoice,
} from "./wizard"

export const ONBOARDING_PLUGIN_ID = "orahako.onboarding"
const DEFAULT_MARKET_URL = "https://orahako.welain.com/api/plugins"
const PROVIDER_CATEGORY = "provider"
const PROVIDER_PLUGIN_SUFFIX = ".provider"

export interface OnboardingPluginConfig extends PluginConfig {
  readonly schools?: readonly OnboardingSchoolChoice[]
  readonly marketUrl?: string
}

export {
  ONBOARDING_COMPLETING_EVENT,
  onboardingDictionary,
  onboardingStore,
  OnboardingWizard,
  type OnboardingDictionary,
  type OnboardingSchoolChoice,
  type OnboardingState,
  type OnboardingStoreInstance,
}

function resolveRuntimeMarketUrl(
  packageRuntime: PluginPackageRuntime,
  configuredUrl?: string
): string {
  if ("marketUrl" in packageRuntime && typeof packageRuntime.marketUrl === "function") {
    const runtimeUrl: unknown = packageRuntime.marketUrl()
    if (typeof runtimeUrl === "string" && runtimeUrl.trim().length > 0) {
      return runtimeUrl
    }
  }
  return configuredUrl ?? DEFAULT_MARKET_URL
}

function resolveProviderSchoolId(plugin: MarketplacePlugin): string | undefined {
  if (!plugin.categories.includes(PROVIDER_CATEGORY)) return undefined
  if (!plugin.id.endsWith(PROVIDER_PLUGIN_SUFFIX)) return undefined
  const schoolId = plugin.id.slice(0, -PROVIDER_PLUGIN_SUFFIX.length)
  return schoolId.length > 0 ? schoolId : undefined
}

function mergeDiscoveredSchools(
  base: readonly OnboardingSchoolChoice[],
  imported: readonly OnboardingSchoolChoice[],
  plugins: readonly MarketplacePlugin[]
): readonly OnboardingSchoolChoice[] {
  const known = new Set(base.map((school) => school.id))
  const combined: OnboardingSchoolChoice[] = [...base]
  for (const school of imported) {
    if (known.has(school.id)) continue
    known.add(school.id)
    combined.push(school)
  }
  for (const plugin of plugins) {
    const schoolId = resolveProviderSchoolId(plugin)
    if (!schoolId || known.has(schoolId)) continue
    known.add(schoolId)
    combined.push({
      id: schoolId,
      name: plugin.name,
      bundleId: plugin.id,
    })
  }
  return combined
}

export const onboardingPlugin = definePlugin({
  manifest: {
    id: ONBOARDING_PLUGIN_ID,
    name: "初始化向导",
    version: "1.0.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "feature",
    providerIndependent: true,
    entry: "index.js",
    description: "首次启动学校选择、市场 Provider 发现与安装、系统权限引导",
    inject: [
      "slots",
      "i18n",
      "storage",
      "providers",
      "provider",
      "session",
      "native",
      "packageRuntime",
    ],
    nativeCapabilities: ["notifications.core@1"],
    configSchema: {
      type: "object",
      properties: {
        marketUrl: { type: "string", minLength: 1 },
        schools: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "name"],
            properties: {
              id: { type: "string", minLength: 1 },
              name: { type: "string", minLength: 1 },
              nameEn: { type: "string", minLength: 1 },
              bundleId: { type: "string", minLength: 1 },
              builtin: { type: "boolean" },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  inject: [
    "slots",
    "i18n",
    "storage",
    "providers",
    "provider",
    "session",
    "native",
    "packageRuntime",
  ] as const,
  optionalInject: ["analytics"] as const,
  apply(ctx, config: OnboardingPluginConfig = {}) {
    const analytics: PluginAnalyticsService | undefined = ctx.analytics
    const { slots, i18n, storage, providers, provider, session, native, packageRuntime } = ctx
    i18n.register(onboardingDictionary)
    let disposed = false
    let discoveryGeneration = 0
    const store = onboardingStore.create(storage)

    const configuredSchools: readonly OnboardingSchoolChoice[] =
      config.schools && config.schools.length > 0
        ? config.schools
        : providers.listProviders().map((id) => ({
            id,
            name: id,
            builtin: true,
          }))

    const schools = createObservableSource<readonly OnboardingSchoolChoice[]>(configuredSchools)
    const schoolsLoading = createObservableSource(false)
    const schoolsError = createObservableSource<string | null>(null)
    const preview = createObservableSource(false)
    let importedSchools: OnboardingSchoolChoice[] = []
    let discoveredMarketPlugins: readonly MarketplacePlugin[] = []

    const resolveExtraSteps = (): readonly string[] => {
      const seen = new Set<string>()
      return slots
        .getSnapshot()
        .contributions.filter(
          (entry) =>
            entry.slot === "onboarding.step" &&
            typeof entry.key === "string" &&
            entry.key.trim().length > 0
        )
        .slice()
        .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
        .reduce<string[]>((acc, entry) => {
          const key = entry.key!.trim()
          if (!seen.has(key)) {
            seen.add(key)
            acc.push(key)
          }
          return acc
        }, [])
    }

    const extraSteps = createObservableSource<readonly string[]>(resolveExtraSteps())
    const syncExtraSteps = (): void => {
      const next = resolveExtraSteps()
      const current = extraSteps.getSnapshot()
      if (next.length === current.length && next.every((item, index) => item === current[index])) {
        return
      }
      extraSteps.set(next)
    }
    const unsubscribeSlots = slots.subscribe(syncExtraSteps)

    const syncSchools = (): void => {
      schools.set(
        mergeDiscoveredSchools(configuredSchools, importedSchools, discoveredMarketPlugins)
      )
    }

    const discoverSchools = async (): Promise<void> => {
      if (disposed) return
      const generation = ++discoveryGeneration
      schoolsLoading.set(true)
      schoolsError.set(null)
      try {
        const { index } = await loadPluginMarket(
          resolveRuntimeMarketUrl(packageRuntime, config.marketUrl)
        )
        if (disposed || generation !== discoveryGeneration) return
        discoveredMarketPlugins = index.plugins
        syncSchools()
      } catch (error) {
        if (disposed || generation !== discoveryGeneration) return
        schoolsError.set(error instanceof Error ? error.message : String(error))
      } finally {
        if (!disposed && generation === discoveryGeneration) {
          schoolsLoading.set(false)
        }
      }
    }

    const importCustomPlugin = async (
      file: Blob
    ): Promise<{
      readonly manifest: PluginManifest
      readonly addedSchoolIds: readonly string[]
    }> => {
      if (typeof packageRuntime.installPackage !== "function") {
        throw new Error("Plugin package sideload is unavailable")
      }
      const beforeIds = new Set(providers.listProviders())
      const manifest = await packageRuntime.installPackage(file)
      const addedSchoolIds = providers.listProviders().filter((id) => !beforeIds.has(id))
      if (!disposed && addedSchoolIds.length > 0) {
        const addedSet = new Set(addedSchoolIds)
        importedSchools = [
          ...importedSchools.filter((school) => !addedSet.has(school.id)),
          ...addedSchoolIds.map((schoolId) => ({
            id: schoolId,
            name: manifest.name,
            bundleId: manifest.id,
            local: true,
          })),
        ]
        syncSchools()
      }
      return { manifest, addedSchoolIds }
    }

    const activateSchoolChoice = async (school: OnboardingSchoolChoice): Promise<void> => {
      if (disposed) return
      const providerReady = providers.hasProvider(school.id)

      if (!providerReady) {
        const pluginId = school.bundleId ?? `${school.id}${PROVIDER_PLUGIN_SUFFIX}`
        const marketUrl = resolveRuntimeMarketUrl(packageRuntime, config.marketUrl)
        const { index } = await loadPluginMarket(marketUrl)
        if (disposed) return
        if (!index.plugins.some((plugin) => plugin.id === pluginId)) {
          throw new Error(`School provider plugin is unavailable: ${pluginId}`)
        }
        await packageRuntime.applyPluginBundle([pluginId], index, marketUrl)
        if (disposed) return
      }

      if (!providers.hasProvider(school.id)) {
        throw new Error(`School provider is not registered: ${school.id}`)
      }

      provider.selectSchool(school.id)
      void provider.initialize().catch(() => {})
    }

    const checkNativePermission = async (
      method: "checkPermissions" | "checkExactAlarmPermission" | "checkBatteryOptimization",
      field: "granted" | "ignored"
    ): Promise<boolean> => {
      if (!native.isNative) return false
      if (!native.capabilities.has("notifications.core@1")) return false
      try {
        const result = await native.capabilities.invoke<Record<string, unknown>>(
          "notifications.core@1",
          method
        )
        return result?.[field] === true
      } catch {
        return false
      }
    }

    slots.inject("shell.overlay", () =>
      slots.register(
        {
          id: "onboarding",
          slot: "shell.overlay",
          order: -100,
          dictionary: onboardingDictionary,
          children: onboardingWizardChildren,
          store,
          inject: () => ({
            hooks: {
              storeHydrated: store.hydrated,
              session: session.state,
              schools,
              schoolsLoading,
              schoolsError,
              preview,
              extraSteps,
            },
            retrySchoolDiscovery: () => {
              void discoverSchools()
            },
            exitPreview: () => {
              preview.set(false)
            },
            hasAnalytics: () => Boolean(analytics?.endpoint),
            setAnalyticsConsent: (enabled: boolean) => {
              analytics?.setConsent(enabled)
            },
            hasMarket: () =>
              Boolean(
                resolveRuntimeMarketUrl(packageRuntime, config.marketUrl) &&
                typeof packageRuntime.setMarketEnabled === "function"
              ),
            getMarketEnabled: () => packageRuntime.getMarketEnabled?.() ?? false,
            setMarketEnabled: (enabled: boolean) => {
              packageRuntime.setMarketEnabled?.(enabled)
            },
            isNative: () => native.isNative,
            hasProvider: (schoolId: string) => providers.hasProvider(schoolId),
            canImportPlugin: () => typeof packageRuntime.installPackage === "function",
            importCustomPlugin,
            activateSchoolChoice,
            checkNotificationPermission: () => checkNativePermission("checkPermissions", "granted"),
            checkExactAlarmPermission: () =>
              checkNativePermission("checkExactAlarmPermission", "granted"),
            checkBatteryOptimization: () =>
              checkNativePermission("checkBatteryOptimization", "ignored"),
            requestNotificationPermission: () => native.requestNotificationPermission(),
            requestExactAlarmPermission: () => native.requestExactAlarmPermission(),
            requestBatteryOptimizationExemption: () => native.requestBatteryOptimizationExemption(),
          }),
        },
        OnboardingWizard
      )
    )

    slots.inject("debug.panels", () =>
      slots.register(
        {
          id: "onboarding-debug",
          slot: "debug.panels",
          order: 30,
          dictionary: onboardingDictionary,
          store,
          inject: () => ({
            startPreview: () => {
              preview.set(true)
            },
          }),
        },
        OnboardingDebugPanel
      )
    )

    ctx.effect(() => () => {
      disposed = true
      unsubscribeSlots()
      store.dispose()
    })
  },
})

export default onboardingPlugin
