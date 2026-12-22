import { describe, expect, it, vi, beforeEach } from "vitest"
import type {
  ProviderRegistryService,
  ProviderRuntimeService,
  ProviderRuntimeSnapshot,
  SessionService,
  SessionSnapshot,
} from "@orahako/academic-sdk"
import {
  createObservableSource,
  PLUGIN_API_VERSION,
  type InstalledPluginSummary,
  type MarketplaceIndex,
  type PluginHostPreferenceSnapshot,
  type PluginPackageRuntime,
} from "@orahako/sdk"
import { createExternalProviderUpdateController } from "../src/external-provider-update"

const mockLoadPluginMarket = vi.fn()

vi.mock("@orahako/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@orahako/sdk")>()
  return {
    ...actual,
    loadPluginMarket: (...args: unknown[]) => mockLoadPluginMarket(...args),
  }
})

function createTestHarness(options?: {
  schoolId?: string | null
  marketEnabled?: boolean
  installed?: readonly InstalledPluginSummary[]
}) {
  const sessionState = createObservableSource<SessionSnapshot>({
    isAuthenticated: false,
    credential: null,
    username: null,
    activeSchoolId: options?.schoolId ?? "neu",
    sessionExpired: false,
    hasHydrated: true,
    artifacts: {},
  })
  const providerState = createObservableSource<ProviderRuntimeSnapshot>({
    status: "unavailable",
    schoolId: options?.schoolId ?? "neu",
    provider: null,
    generation: 0,
    error: null,
  })
  const prefState = createObservableSource<PluginHostPreferenceSnapshot>({
    marketEnabled: options?.marketEnabled ?? true,
    updatesEnabled: true,
    cloudHostingEnabled: true,
    customMarketUrl: "",
    activeShell: undefined,
    activeTheme: undefined,
    startupPage: undefined,
  })

  const initialize = vi.fn(async () => null)
  const installFromUrl = vi.fn(async () => ({
    id: "neu.provider",
    name: "NEU Provider",
    version: "1.1.0",
    apiVersion: PLUGIN_API_VERSION,
    kind: "provider" as const,
    entry: "index.js",
  }))
  const applyPluginBundle = vi.fn()

  const installed = options?.installed ?? [
    {
      manifest: {
        id: "neu.provider",
        name: "NEU Provider",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "provider",
        entry: "index.js",
      },
      installedAt: 1,
      fileCount: 1,
      byteSize: 100,
    },
  ]

  const packageRuntime: PluginPackageRuntime = {
    installFromUrl,
    applyPluginBundle,
    assetUrl: () => undefined,
    nativeCapabilities: () => [],
    listInstalled: vi.fn(async () => installed),
    marketUrl: () => "https://example.com/api/plugins",
    appVersion: () => "0.16.0",
    preferenceState: prefState,
  }

  const session = {
    state: sessionState,
    getSnapshot: () => sessionState.getSnapshot(),
  } as unknown as SessionService

  const provider = {
    state: providerState,
    getSnapshot: () => providerState.getSnapshot(),
    initialize,
  } as unknown as ProviderRuntimeService

  const providers = {
    subscribe: () => () => {},
    listProviders: () => [],
    hasProvider: () => true,
  } as unknown as ProviderRegistryService

  return {
    sessionState,
    providerState,
    prefState,
    packageRuntime,
    session,
    provider,
    providers,
    initialize,
    installFromUrl,
    applyPluginBundle,
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe("createExternalProviderUpdateController", () => {
  beforeEach(() => {
    mockLoadPluginMarket.mockReset()
  })

  it("stays hidden for built-in providers not present in listInstalled", async () => {
    const h = createTestHarness({ schoolId: "ysu", installed: [] })
    const ctrl = createExternalProviderUpdateController({
      packageRuntime: h.packageRuntime,
      session: h.session,
      provider: h.provider,
      providers: h.providers,
    })
    await flushMicrotasks()

    expect(ctrl.state.getSnapshot().visible).toBe(false)
    expect(await ctrl.checkForUpdate()).toEqual({ kind: "unavailable" })
    ctrl.dispose()
  })

  it("stays hidden when online market service is disabled", async () => {
    const h = createTestHarness({ schoolId: "neu", marketEnabled: false })
    const ctrl = createExternalProviderUpdateController({
      packageRuntime: h.packageRuntime,
      session: h.session,
      provider: h.provider,
      providers: h.providers,
    })
    await flushMicrotasks()

    expect(ctrl.state.getSnapshot().visible).toBe(false)
    ctrl.dispose()
  })

  it("checks for market update, installs the release directly, and re-initializes provider", async () => {
    const h = createTestHarness({ schoolId: "neu", marketEnabled: true })
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-16T00:00:00Z",
      plugins: [
        {
          id: "neu.provider",
          name: "NEU Provider",
          summary: "External provider",
          categories: ["provider"],
          author: "tester",
          trust: "verified",
          versions: [
            {
              version: "1.1.0",
              apiVersion: 1,
              zipUrl: "https://example.com/neu-1.1.0.zip",
              sha256: "a".repeat(64),
              size: 100,
              publishedAt: "2026-12-16T00:00:00Z",
              minAppVersion: "0.15.0",
              platforms: ["web", "android", "harmony"],
            },
          ],
        },
      ],
    }
    mockLoadPluginMarket.mockResolvedValue({ index: marketIndex, cached: false })

    const ctrl = createExternalProviderUpdateController({
      packageRuntime: h.packageRuntime,
      session: h.session,
      provider: h.provider,
      providers: h.providers,
    })
    await flushMicrotasks()

    expect(ctrl.state.getSnapshot()).toMatchObject({
      visible: true,
      pluginId: "neu.provider",
      installedVersion: "1.0.0",
      status: "idle",
    })

    const checkOutcome = await ctrl.checkForUpdate()
    expect(checkOutcome).toEqual({ kind: "available", version: "1.1.0" })
    expect(ctrl.state.getSnapshot()).toMatchObject({
      status: "available",
      latestVersion: "1.1.0",
    })

    const applyOutcome = await ctrl.applyUpdate()
    expect(applyOutcome).toEqual({ kind: "updated", version: "1.1.0" })
    expect(h.installFromUrl).toHaveBeenCalledWith(
      "https://example.com/neu-1.1.0.zip",
      "a".repeat(64),
      { id: "neu.provider", version: "1.1.0", label: "NEU Provider" }
    )
    expect(h.applyPluginBundle).not.toHaveBeenCalled()
    expect(h.initialize).toHaveBeenCalledTimes(1)
    expect(ctrl.state.getSnapshot()).toMatchObject({
      installedVersion: "1.1.0",
      latestVersion: null,
      status: "up-to-date",
    })
    ctrl.dispose()
  })

  it("reports an error when the landed provider version does not match the update", async () => {
    const h = createTestHarness({ schoolId: "neu", marketEnabled: true })
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-16T00:00:00Z",
      plugins: [
        {
          id: "neu.provider",
          name: "NEU Provider",
          summary: "External provider",
          categories: ["provider"],
          author: "tester",
          trust: "verified",
          versions: [
            {
              version: "1.1.0",
              apiVersion: 1,
              zipUrl: "https://example.com/neu-1.1.0.zip",
              sha256: "a".repeat(64),
              size: 100,
              publishedAt: "2026-12-16T00:00:00Z",
              minAppVersion: "0.15.0",
              platforms: ["web", "android", "harmony"],
            },
          ],
        },
      ],
    }
    mockLoadPluginMarket.mockResolvedValue({ index: marketIndex, cached: false })
    h.installFromUrl.mockResolvedValueOnce({
      id: "neu.provider",
      name: "NEU Provider",
      version: "1.0.0",
      apiVersion: PLUGIN_API_VERSION,
      kind: "provider",
      entry: "index.js",
    })
    const ctrl = createExternalProviderUpdateController({
      packageRuntime: h.packageRuntime,
      session: h.session,
      provider: h.provider,
      providers: h.providers,
    })
    await flushMicrotasks()
    expect(await ctrl.checkForUpdate()).toEqual({ kind: "available", version: "1.1.0" })

    const outcome = await ctrl.applyUpdate()

    expect(outcome.kind).toBe("error")
    if (outcome.kind !== "error") throw new Error("Expected a version mismatch")
    expect(outcome.error).toEqual(
      new Error("Provider update version mismatch: expected 1.1.0, landed 1.0.0")
    )
    expect(h.initialize).not.toHaveBeenCalled()
    expect(ctrl.state.getSnapshot()).toMatchObject({
      installedVersion: "1.0.0",
      latestVersion: "1.1.0",
      status: "error",
    })
    ctrl.dispose()
  })
})
