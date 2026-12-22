import { describe, expect, it, vi, type Mock } from "vitest"
import {
  defineSchoolProvider,
  ProviderErrorCode,
  REMEMBERED_PASSWORD_ARTIFACT,
  REMEMBERED_USERNAME_ARTIFACT,
  type ProviderRuntimeSnapshot,
  type SchoolProvider,
  type SessionService,
  type SessionSnapshot,
} from "@orahako/academic-sdk"
import { PluginRuntime } from "@orahako/kernel"
import { Context, createObservableSource } from "@orahako/sdk"
import {
  ProviderPluginRegistry,
  ProviderRuntime,
  providerRegistryRuntimePlugin,
  providerRuntimePlugin,
} from "../src"

type ControllableProvider = SchoolProvider & {
  initialize: Mock<() => Promise<void>>
  reset: Mock<() => Promise<void>>
  logout: Mock<() => Promise<void>>
  dispose: Mock<() => Promise<void>>
  resetDerivedSessions: Mock<() => void>
  relogin: Mock<(options?: { silent?: boolean }) => Promise<boolean>>
}

function makeProvider(id: string, name = id): ControllableProvider {
  const initialize = vi.fn(async () => {})
  const reset = vi.fn(async () => {})
  const logout = vi.fn(async () => {})
  const dispose = vi.fn(async () => {})
  const resetDerivedSessions = vi.fn()
  const relogin = vi.fn(async (_options?: { silent?: boolean }) => true)

  const base = defineSchoolProvider({
    id,
    name,
    timeZone: "Asia/Shanghai",
    slices: {},
    initialize,
    reset,
    logout,
    dispose,
    resetDerivedSessions,
    relogin,
  })
  return { ...base, initialize, reset, logout, dispose, resetDerivedSessions, relogin }
}

function makeMockSession(initialSchoolId: string | null = null): SessionService {
  const state = createObservableSource<SessionSnapshot>({
    activeSchoolId: initialSchoolId,
    credential: initialSchoolId ? "cred" : null,
    username: initialSchoolId ? "user1" : null,
    isAuthenticated: Boolean(initialSchoolId),
    sessionExpired: true,
    hasHydrated: true,
    artifacts: {},
  })

  return {
    state,
    getSnapshot: state.getSnapshot,
    subscribe: state.subscribe,
    setCredential: vi.fn((input) => {
      state.set((prev) => ({
        ...prev,
        activeSchoolId: input.schoolId,
        credential: input.credential,
        username: input.username ?? null,
        isAuthenticated: true,
        sessionExpired: false,
      }))
    }),
    activateSchool: vi.fn((schoolId: string) => {
      state.set((prev) => ({ ...prev, activeSchoolId: schoolId, sessionExpired: false }))
    }),
    clearCredential: vi.fn(),
    setSessionExpired: vi.fn((expired: boolean) => {
      state.set((prev) => ({ ...prev, sessionExpired: expired }))
    }),
    setArtifact: vi.fn((key: string, value: string | null) => {
      state.set((prev) => {
        const artifacts = { ...prev.artifacts }
        if (value === null) delete artifacts[key]
        else artifacts[key] = value
        return { ...prev, artifacts }
      })
    }),
    getArtifact: (key: string) => state.getSnapshot().artifacts[key] ?? null,
    createCookieJar: vi.fn(),
    fetchWithJar: vi.fn(),
  }
}

describe("ProviderRuntime & providerRuntimePlugin", () => {
  it("fails closed without falling back to other schools when selection is missing or unregistered", () => {
    const registry = new ProviderPluginRegistry()
    registry.registerProvider("other", () => makeProvider("other"))
    const session = makeMockSession(null)
    const runtime = new ProviderRuntime({
      ctx: new Context(),
      registry,
      session,
    })

    expect(() => runtime.getActive()).toThrow("No school provider is selected")
    expect(runtime.getSnapshot().status).toBe("unavailable")

    expect(() => runtime.selectSchool("missing")).toThrow("Unsupported school provider: missing")
    expect(runtime.getSnapshot()).toMatchObject({
      status: "unavailable",
      schoolId: "missing",
      provider: null,
    })

    expect(() => runtime.selectSchool("")).toThrow("school id is required")
    runtime.dispose()
  })

  it("reuses in-flight initialization per generation and emits provider/changed + provider/ready", async () => {
    const ctx = new Context()
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    const gate = Promise.withResolvers<void>()
    ysu.initialize.mockReturnValue(gate.promise)
    registry.registerProvider("ysu", () => ysu)

    const changed: ProviderRuntimeSnapshot[] = []
    const ready: ProviderRuntimeSnapshot[] = []
    ctx.on("provider/changed", (snap) => changed.push(snap))
    ctx.on("provider/ready", (snap) => ready.push(snap))

    const session = makeMockSession(null)
    const runtime = new ProviderRuntime({
      ctx,
      registry,
      session,
      defaultSchoolId: "ysu",
    })

    const p1 = runtime.initialize()
    const p2 = runtime.initialize()
    expect(p1).toBe(p2)
    expect(ysu.initialize).toHaveBeenCalledTimes(1)
    expect(session.activateSchool).toHaveBeenCalledWith("ysu")
    expect(runtime.getSnapshot().status).toBe("initializing")

    gate.resolve()
    await expect(p1).resolves.toBe(ysu)
    expect(runtime.getSnapshot()).toMatchObject({
      status: "ready",
      schoolId: "ysu",
      provider: ysu,
      generation: 1,
    })
    expect(ready).toHaveLength(1)
    expect(changed.map((s) => s.status)).toContain("ready")

    // Calling initialize() when already ready returns cached provider immediately
    await expect(runtime.initialize()).resolves.toBe(ysu)
    expect(ysu.initialize).toHaveBeenCalledTimes(1)

    runtime.dispose()
  })

  it("waits for the retired provider's async dispose before initializing its replacement", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    const zmu = makeProvider("zmu")
    const disposeGate = Promise.withResolvers<void>()
    ysu.dispose.mockReturnValueOnce(disposeGate.promise)
    registry.registerProvider("ysu", () => ysu)
    registry.registerProvider("zmu", () => zmu)

    const session = makeMockSession("ysu")
    const runtime = new ProviderRuntime({ ctx: new Context(), registry, session })

    await runtime.initialize()
    expect(runtime.getSnapshot().status).toBe("ready")

    expect(runtime.selectSchool("zmu")).toBe(zmu)
    const replacementInit = runtime.initialize()

    // The replacement must not touch provider state while the old instance is
    // still disposing; user-facing reset/logout paths must not be reused.
    expect(zmu.initialize).not.toHaveBeenCalled()
    expect(ysu.reset).not.toHaveBeenCalled()
    expect(ysu.logout).not.toHaveBeenCalled()

    disposeGate.resolve()
    await expect(replacementInit).resolves.toBe(zmu)
    expect(ysu.dispose).toHaveBeenCalledTimes(1)
    expect(zmu.initialize).toHaveBeenCalledTimes(1)
    expect(runtime.getSnapshot()).toMatchObject({ status: "ready", provider: zmu })

    runtime.dispose()
  })

  it("keeps the current ready provider untouched when a school switch factory fails", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    registry.registerProvider("ysu", () => ysu)
    registry.registerProvider("zmu", () => {
      throw new Error("zmu factory failed")
    })

    const session = makeMockSession("ysu")
    const runtime = new ProviderRuntime({ ctx: new Context(), registry, session })

    const provider = runtime.selectSchool("ysu")
    await runtime.initialize()
    expect(provider).toBe(ysu)
    expect(runtime.getSnapshot()).toMatchObject({ status: "ready", provider: ysu })

    expect(() => runtime.selectSchool("zmu")).toThrow("zmu factory failed")
    expect(runtime.getSnapshot()).toMatchObject({
      status: "ready",
      schoolId: "ysu",
      provider: ysu,
    })
    expect(ysu.dispose).not.toHaveBeenCalled()

    await expect(runtime.initialize()).resolves.toBe(ysu)
    runtime.dispose()
  })

  it("guards generation races across reset, school switch, logout, and relogin", async () => {
    const ctx = new Context()
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    const zmu = makeProvider("zmu")
    registry.registerProvider("ysu", () => ysu)
    registry.registerProvider("zmu", () => zmu)

    const session = makeMockSession("ysu")
    const runtime = new ProviderRuntime({ ctx, registry, session })

    // 1. Stale initialize superseded by school switch
    const initGate1 = Promise.withResolvers<void>()
    ysu.initialize.mockReturnValueOnce(initGate1.promise)
    const staleInit = runtime.initialize()
    const staleReject = expect(staleInit).rejects.toMatchObject({
      code: ProviderErrorCode.UNKNOWN,
      status: 409,
    })

    expect(runtime.selectSchool("zmu")).toBe(zmu)
    await vi.waitFor(() => expect(ysu.dispose).toHaveBeenCalledTimes(1))
    expect(ysu.reset).not.toHaveBeenCalled()
    initGate1.resolve()
    await staleReject
    expect(runtime.getSnapshot().schoolId).toBe("zmu")
    expect(runtime.getSnapshot().status).toBe("initializing")

    // 2. Initialize zmu to ready
    await runtime.initialize()
    expect(runtime.getSnapshot().status).toBe("ready")

    // 3. Stale relogin superseded by logout must return false and NOT clear sessionExpired
    session.setSessionExpired(true)
    const reloginGate = Promise.withResolvers<boolean>()
    zmu.relogin.mockReturnValueOnce(reloginGate.promise)
    const reloginPromise = runtime.relogin()
    await runtime.logout()
    expect(zmu.logout).toHaveBeenCalledTimes(1)
    reloginGate.resolve(true)
    await expect(reloginPromise).resolves.toBe(false)

    // 4. Valid relogin clears sessionExpired
    await runtime.initialize()
    session.setSessionExpired(true)
    zmu.relogin.mockResolvedValueOnce(true)
    await expect(runtime.relogin()).resolves.toBe(true)
    expect(session.setSessionExpired).toHaveBeenLastCalledWith(false)

    runtime.dispose()
  })

  it("reacts to providers.subscribe when active school's provider plugin loads, reloads, or unloads", async () => {
    const kernel = new PluginRuntime()
    const session = makeMockSession("ysu")
    kernel.context.set("session", session)
    kernel.register(providerRegistryRuntimePlugin, "builtin")
    kernel.register(providerRuntimePlugin, "builtin", { defaultSchoolId: "ysu" })

    await kernel.startAndWait(providerRegistryRuntimePlugin.manifest.id)
    await kernel.startAndWait(providerRuntimePlugin.manifest.id)

    const providers = kernel.context.get("providers")!
    const providerRuntime = kernel.context.get("provider")!

    // Initially "ysu" is not registered -> selectSchool marks unavailable for "ysu"
    expect(() => providerRuntime.selectSchool("ysu")).toThrow("Unsupported school provider: ysu")
    expect(providerRuntime.getSnapshot()).toMatchObject({
      status: "unavailable",
      schoolId: "ysu",
      provider: null,
    })

    // Dynamically registering "ysu" activates v1 in initializing state
    const ysuV1 = makeProvider("ysu", "YSU v1")
    const disposeV1 = providers.registerProvider("ysu", () => ysuV1)
    expect(providerRuntime.getSnapshot()).toMatchObject({
      status: "initializing",
      schoolId: "ysu",
      provider: ysuV1,
    })
    await providerRuntime.initialize()
    expect(providerRuntime.getSnapshot().status).toBe("ready")

    // Hot-reloading "ysu" with v2 retires v1, bumps generation, and mounts v2
    const genBefore = providerRuntime.getSnapshot().generation
    const ysuV2 = makeProvider("ysu", "YSU v2")
    const disposeV2 = providers.registerProvider("ysu", () => ysuV2)
    await vi.waitFor(() => expect(ysuV1.dispose).toHaveBeenCalledTimes(1))
    expect(ysuV1.reset).not.toHaveBeenCalled()
    expect(ysuV1.logout).not.toHaveBeenCalled()
    expect(providerRuntime.getSnapshot().generation).toBeGreaterThan(genBefore)
    expect(providerRuntime.getSnapshot().provider).toBe(ysuV2)
    expect(providerRuntime.getSnapshot().status).toBe("initializing")

    disposeV1() // Stale disposer does nothing
    expect(providerRuntime.getSnapshot().provider).toBe(ysuV2)

    // Unloading v2 transitions runtime back to unavailable
    disposeV2()
    await vi.waitFor(() => expect(ysuV2.dispose).toHaveBeenCalledTimes(1))
    expect(ysuV2.reset).not.toHaveBeenCalled()
    expect(providerRuntime.getSnapshot()).toMatchObject({
      status: "unavailable",
      schoolId: "ysu",
      provider: null,
    })

    kernel.dispose()
  })

  it("resets derived sessions on credential identity changes but not artifact-only writes", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    registry.registerProvider("ysu", () => ysu)
    const session = makeMockSession("ysu")
    const runtime = new ProviderRuntime({ ctx: new Context(), registry, session })
    await runtime.initialize()
    ysu.initialize.mockClear()

    session.setArtifact(REMEMBERED_USERNAME_ARTIFACT, "user1")
    expect(ysu.resetDerivedSessions).not.toHaveBeenCalled()
    expect(runtime.getSnapshot().status).toBe("ready")

    const generation = runtime.getSnapshot().generation
    session.setCredential({ schoolId: "ysu", credential: "next", username: "user2" })
    expect(ysu.resetDerivedSessions).toHaveBeenCalledTimes(1)
    expect(runtime.getSnapshot()).toMatchObject({
      status: "initializing",
      provider: ysu,
      generation: generation + 1,
    })

    await runtime.initialize()
    expect(ysu.initialize).toHaveBeenCalledTimes(1)
    expect(runtime.getSnapshot().status).toBe("ready")

    await runtime.dispose()
    session.setCredential({ schoolId: "ysu", credential: "later", username: "user3" })
    expect(ysu.resetDerivedSessions).toHaveBeenCalledTimes(1)
  })

  it("does not invalidate its own generation when provider relogin renews the credential", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    registry.registerProvider("ysu", () => ysu)
    const session = makeMockSession("ysu")
    ysu.relogin.mockImplementationOnce(async () => {
      session.setCredential({ schoolId: "ysu", credential: "renewed", username: "user1" })
      return true
    })
    const runtime = new ProviderRuntime({ ctx: new Context(), registry, session })
    await runtime.initialize()
    ysu.initialize.mockClear()
    const generation = runtime.getSnapshot().generation

    await expect(runtime.relogin()).resolves.toBe(true)
    expect(ysu.resetDerivedSessions).not.toHaveBeenCalled()
    expect(runtime.getSnapshot()).toMatchObject({ status: "ready", generation })
    await runtime.initialize()
    expect(ysu.initialize).not.toHaveBeenCalled()
    await runtime.dispose()
  })

  it("keeps relogin modes separate and propagates invalid-credential failures", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu")
    registry.registerProvider("ysu", () => ysu)
    const session = makeMockSession("ysu")
    const interactive = Promise.withResolvers<boolean>()
    const silent = Promise.withResolvers<boolean>()
    ysu.relogin.mockImplementation((options) =>
      options?.silent ? silent.promise : interactive.promise
    )
    const runtime = new ProviderRuntime({ ctx: new Context(), registry, session })
    await runtime.initialize()

    const interactiveAttempt = runtime.relogin()
    const silentAttempt = runtime.relogin({ silent: true })
    await vi.waitFor(() => expect(ysu.relogin).toHaveBeenCalledTimes(2))
    silent.resolve(false)
    interactive.resolve(true)
    await expect(silentAttempt).resolves.toBe(false)
    await expect(interactiveAttempt).resolves.toBe(true)

    ysu.relogin.mockRejectedValueOnce(
      Object.assign(new Error("wrong password"), {
        code: ProviderErrorCode.AUTH_INVALID_CREDENTIAL,
      })
    )
    await expect(runtime.relogin()).rejects.toMatchObject({
      code: ProviderErrorCode.AUTH_INVALID_CREDENTIAL,
    })
    await runtime.dispose()
  })

  it("prefers external relogin handlers, persists renewed credential and artifacts, and falls back to provider.relogin", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu", "YSU")
    registry.registerProvider("ysu", () => ysu)
    const session = makeMockSession("ysu")
    const runtime = new ProviderRuntime({
      ctx: new Context(),
      registry,
      session,
    })

    await runtime.initialize()
    ysu.initialize.mockClear()

    let resolveHandler!: (
      value: {
        credential: { schoolId: string; credential: string; username: string }
        artifacts: Record<string, string>
      } | null
    ) => void
    const externalHandler = vi.fn(
      () =>
        new Promise<{
          credential: { schoolId: string; credential: string; username: string }
          artifacts: Record<string, string>
        } | null>((resolve) => {
          resolveHandler = resolve
        })
    )
    const disposeHandler = registry.registerReloginHandler("ysu", externalHandler)

    // Concurrent relogin calls should be deduplicated into one handler invocation.
    const pendingA = runtime.relogin()
    const pendingB = runtime.relogin()
    expect(externalHandler).toHaveBeenCalledTimes(1)

    resolveHandler({
      credential: { schoolId: "ysu", credential: "fresh-tgc", username: "20230001" },
      artifacts: { externalSession: '{"token":"next"}' },
    })

    await expect(Promise.all([pendingA, pendingB])).resolves.toEqual([true, true])
    expect(session.setCredential).toHaveBeenCalledWith({
      schoolId: "ysu",
      credential: "fresh-tgc",
      username: "20230001",
    })
    expect(session.setArtifact).toHaveBeenCalledWith("externalSession", '{"token":"next"}', "ysu")
    expect(ysu.initialize).toHaveBeenCalledTimes(1)
    expect(ysu.relogin).not.toHaveBeenCalled()
    expect(session.setSessionExpired).toHaveBeenCalledWith(false)

    // After disposing the external handler, relogin falls back to built-in provider.relogin().
    disposeHandler()
    await expect(runtime.relogin()).resolves.toBe(true)
    expect(ysu.relogin).toHaveBeenCalledTimes(1)

    await runtime.dispose()
  })

  it("preserves remembered credentials when an external relogin handler renews the session", async () => {
    const registry = new ProviderPluginRegistry()
    const ysu = makeProvider("ysu", "YSU")
    registry.registerProvider("ysu", () => ysu)
    const session = makeMockSession("ysu")
    let snapshot: SessionSnapshot = {
      ...session.getSnapshot(),
      username: "20230001",
      artifacts: {
        [REMEMBERED_USERNAME_ARTIFACT]: "20230001",
        [REMEMBERED_PASSWORD_ARTIFACT]: "secret",
      },
    }
    session.getSnapshot = () => snapshot
    session.setCredential = vi.fn((input) => {
      snapshot = {
        ...snapshot,
        credential: input.credential,
        username: input.username ?? null,
        artifacts: {},
      }
    })
    session.setArtifact = vi.fn((key, value) => {
      const next = { ...snapshot.artifacts }
      if (value === null) {
        delete next[key]
      } else {
        next[key] = value
      }
      snapshot = { ...snapshot, artifacts: next }
    })

    const runtime = new ProviderRuntime({
      ctx: new Context(),
      registry,
      session,
    })
    await runtime.initialize()

    registry.registerReloginHandler("ysu", async () => ({
      credential: { schoolId: "ysu", credential: "fresh-tgc", username: "20230001" },
      artifacts: { externalSession: '{"token":"next"}' },
    }))

    await expect(runtime.relogin()).resolves.toBe(true)
    expect(snapshot.artifacts).toEqual({
      [REMEMBERED_USERNAME_ARTIFACT]: "20230001",
      [REMEMBERED_PASSWORD_ARTIFACT]: "secret",
      externalSession: '{"token":"next"}',
    })

    await runtime.dispose()
  })
})
