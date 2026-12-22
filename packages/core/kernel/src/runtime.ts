import semver from "semver"
import {
  CONTEXT_INTERNALS,
  Context,
  isScopedPluginService,
  PLUGIN_SERVICE_SCOPE,
  type AnyDefinedPlugin,
  type ObservableSource,
  type PluginConfig,
  type PluginManifest,
} from "@orahako/sdk"
import { validatePluginConfig } from "./config"

export type PluginSource = "builtin" | "external"
export type PluginStatus = "registered" | "waiting" | "starting" | "active" | "disabled" | "failed"

export class PluginDependencyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PluginDependencyError"
  }
}

export interface PluginState {
  readonly manifest: PluginManifest
  readonly source: PluginSource
  readonly status: PluginStatus
  readonly error?: string
}

export interface PluginInjectMeta {
  readonly required?: boolean
}

export type PluginInjectDeclaration = readonly string[] | Readonly<Record<string, PluginInjectMeta>>

export type RuntimePluginExecutable =
  | AnyDefinedPlugin
  | {
      readonly inject?: PluginInjectDeclaration
      readonly optionalInject?: PluginInjectDeclaration
      readonly configSchema?: Record<string, unknown>
      apply(ctx: Context, config: PluginConfig): void | Promise<void>
    }
  | (((ctx: Context, config: PluginConfig) => void | Promise<void>) & {
      readonly inject?: PluginInjectDeclaration
      readonly optionalInject?: PluginInjectDeclaration
      readonly configSchema?: Record<string, unknown>
    })

interface NormalizedInjectMeta {
  readonly required: boolean
}

interface RegisteredPlugin {
  manifest: PluginManifest
  executable: RuntimePluginExecutable
  config: PluginConfig
  resolvedConfig?: PluginConfig
  source: PluginSource
  inject: Record<string, NormalizedInjectMeta>
  requiredServices: readonly string[]
  generation: number
  scope?: Context
  mounted: boolean
  pendingCount: number
  status: PluginStatus
  error?: string
  cleanup: Set<Promise<void>>
  restarting: boolean
  attempt: number
}

/**
 * An in-flight apply or cleanup-wait that a startup timeout or stop may
 * explicitly abandon so `flush`/`dispose` stay bounded.
 */
interface ApplyAbandon {
  readonly plugin: RegisteredPlugin
  readonly generation: number
  readonly attempt: number
  readonly signal: Promise<void>
  abandoned: boolean
  abandon(): void
  release(): void
}

export interface RegisterPluginOptions {
  readonly prevalidated?: boolean
  readonly overrideInject?: readonly string[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  )
}

function normalizeInject(
  input: PluginInjectDeclaration | undefined,
  defaultRequired: boolean
): Record<string, NormalizedInjectMeta> {
  if (!input) return {}
  if (Array.isArray(input)) {
    const out: Record<string, NormalizedInjectMeta> = {}
    for (const name of input as readonly string[]) {
      out[name] = { required: defaultRequired }
    }
    return out
  }
  const record = input as Readonly<Record<string, PluginInjectMeta>>
  const out: Record<string, NormalizedInjectMeta> = {}
  for (const [name, meta] of Object.entries(record)) {
    out[name] = { required: meta?.required ?? defaultRequired }
  }
  return out
}

function invokeExecutable(
  executable: RuntimePluginExecutable,
  ctx: Context,
  config: PluginConfig
): void | Promise<void> {
  if (typeof executable === "function") {
    return executable(ctx, config)
  }
  return (executable.apply as (c: Context, cfg: PluginConfig) => void | Promise<void>)(ctx, config)
}

/**
 * Proxy-free native plugin runtime with O(1) service dependency indexing and
 * lazy state snapshot evaluation.
 */
export class PluginRuntime {
  readonly context = new Context()
  readonly state: ObservableSource<readonly PluginState[]>
  private readonly listeners = new Set<() => void>()
  private readonly plugins = new Map<string, RegisteredPlugin>()
  private readonly consumersByService = new Map<string, Set<RegisteredPlugin>>()
  private readonly pendingMounts = new Set<Promise<void>>()
  private readonly pendingApplies = new Set<Promise<void>>()
  private readonly pendingCleanupRecycling = new Set<Promise<void>>()
  /** Explicitly abandoned apply/wait promises; never awaited by flush/dispose. */
  private readonly applyAbandons = new Set<ApplyAbandon>()
  private readonly cleanupById = new Map<string, Set<Promise<void>>>()
  /** Registration epoch per cleanup set, so delayed recycling never drops a new owner. */
  private readonly cleanupEpoch = new WeakMap<Set<Promise<void>>, number>()
  private cachedSnapshot: readonly PluginState[] = []
  private snapshotDirty = false
  private disposed = false
  private disposal?: Promise<void>
  private publishBatchDepth = 0
  private publishDirty = false

  constructor() {
    this.state = {
      getSnapshot: () => this.getSnapshot(),
      subscribe: (listener) => this.subscribe(listener),
    }

    this.context[CONTEXT_INTERNALS].observeServices((name, nextValue, prevValue) => {
      this.handleServiceChange(name, nextValue, prevValue)
    })
  }

  register(
    pluginOrManifest: AnyDefinedPlugin | PluginManifest,
    definitionOrSource: RuntimePluginExecutable | PluginSource,
    sourceOrConfig?: PluginSource | PluginConfig,
    maybeConfig: PluginConfig = {},
    options?: RegisterPluginOptions
  ): void {
    let manifest: PluginManifest
    let executable: RuntimePluginExecutable
    let source: PluginSource
    let rawConfig: PluginConfig

    if ("manifest" in pluginOrManifest && "apply" in pluginOrManifest) {
      manifest = pluginOrManifest.manifest
      executable = pluginOrManifest
      source = typeof definitionOrSource === "string" ? definitionOrSource : "builtin"
      rawConfig =
        sourceOrConfig && typeof sourceOrConfig === "object" ? sourceOrConfig : maybeConfig
    } else {
      manifest = pluginOrManifest
      executable = definitionOrSource as RuntimePluginExecutable
      source = (sourceOrConfig as PluginSource | undefined) ?? "builtin"
      rawConfig = maybeConfig
    }

    const schema =
      typeof executable === "object" && executable.configSchema !== undefined
        ? executable.configSchema
        : manifest.configSchema
    const resolvedManifest: PluginManifest =
      schema !== undefined && manifest.configSchema === undefined
        ? { ...manifest, configSchema: schema }
        : manifest

    const previous = this.plugins.get(resolvedManifest.id)
    const shouldRemount =
      previous?.status === "active" ||
      previous?.status === "starting" ||
      previous?.status === "waiting"
    if (previous) {
      this.invalidateDependents(resolvedManifest.id, resolvedManifest.version)
      this.stop(resolvedManifest.id, false)
      this.unindexConsumers(previous)
    }

    const inject: Record<string, NormalizedInjectMeta> = {}
    if (options?.overrideInject) {
      const definitionOptionalInject =
        "optionalInject" in executable && executable.optionalInject !== undefined
          ? normalizeInject(executable.optionalInject, false)
          : {}
      Object.assign(inject, definitionOptionalInject)
      for (const name of options.overrideInject) {
        inject[name] = { required: true }
      }
    } else {
      const definitionInject =
        "inject" in executable && executable.inject !== undefined
          ? normalizeInject(executable.inject, true)
          : {}
      const definitionOptionalInject =
        "optionalInject" in executable && executable.optionalInject !== undefined
          ? normalizeInject(executable.optionalInject, false)
          : {}
      Object.assign(inject, definitionOptionalInject, definitionInject)
      for (const name of resolvedManifest.inject ?? []) {
        inject[name] = { required: true }
      }
    }
    const requiredServices = Object.entries(inject)
      .filter(([, meta]) => meta.required)
      .map(([name]) => name)

    const cleanup = this.cleanupById.get(resolvedManifest.id) ?? new Set<Promise<void>>()
    this.cleanupById.set(resolvedManifest.id, cleanup)
    this.cleanupEpoch.set(cleanup, (this.cleanupEpoch.get(cleanup) ?? 0) + 1)

    const registered: RegisteredPlugin = {
      manifest: resolvedManifest,
      executable,
      config: rawConfig,
      ...(options?.prevalidated ? { resolvedConfig: rawConfig } : {}),
      source,
      inject,
      requiredServices,
      generation: 0,
      mounted: false,
      pendingCount: 0,
      status: "registered",
      cleanup,
      restarting: false,
      attempt: 0,
    }
    this.plugins.set(resolvedManifest.id, registered)
    this.indexConsumers(registered)

    if (shouldRemount) {
      this.start(resolvedManifest.id)
    } else {
      this.publish()
    }
  }

  private indexConsumers(plugin: RegisteredPlugin): void {
    for (const serviceName of Object.keys(plugin.inject)) {
      let bucket = this.consumersByService.get(serviceName)
      if (!bucket) {
        bucket = new Set()
        this.consumersByService.set(serviceName, bucket)
      }
      bucket.add(plugin)
    }
  }

  private unindexConsumers(plugin: RegisteredPlugin): void {
    for (const serviceName of Object.keys(plugin.inject)) {
      const bucket = this.consumersByService.get(serviceName)
      if (!bucket) continue
      bucket.delete(plugin)
      if (bucket.size === 0) {
        this.consumersByService.delete(serviceName)
      }
    }
  }

  private handleServiceChange(name: string, nextValue: unknown, prevValue: unknown): void {
    if (this.disposed || nextValue === prevValue) return
    const consumers = this.consumersByService.get(name)
    if (!consumers || consumers.size === 0) return

    for (const plugin of Array.from(consumers)) {
      if (this.disposed || !plugin.mounted || plugin.restarting) continue
      if (plugin.manifest.provides?.includes(name)) continue
      const meta = plugin.inject[name]
      if (!meta) continue

      if (meta.required) {
        plugin.restarting = true
        try {
          // A service publication can cascade through another provider and
          // start this consumer before its own turn in the observer loop.
          // Always invalidate the old attempt, even when this event had no
          // previous value; an earlier cascade may already have created a scope.
          plugin.attempt += 1
          plugin.pendingCount = 0
          this.abandonApplies(plugin, plugin.generation)
          this.disposePluginScope(plugin)

          if (this.hasMissingRequiredServices(plugin)) {
            plugin.status = "waiting"
            plugin.pendingCount = 0
            this.publish()
          } else if (nextValue !== undefined) {
            const resolvedConfig =
              plugin.resolvedConfig ?? validatePluginConfig(plugin.manifest, plugin.config)
            plugin.resolvedConfig = resolvedConfig
            plugin.attempt += 1
            plugin.pendingCount = 0
            this.abandonApplies(plugin, plugin.generation)
            if (plugin.status === "failed") {
              plugin.status = "starting"
              plugin.error = undefined
            }
            this.scheduleApply(plugin, plugin.generation, plugin.attempt, resolvedConfig)
          }
        } finally {
          plugin.restarting = false
        }
      } else {
        // Optional dependency: waiting plugins have not applied yet and will
        // pick up the latest optional service naturally once required ones arrive.
        if (plugin.status === "waiting") continue
        if (plugin.status !== "active" && plugin.status !== "starting") continue

        plugin.restarting = true
        try {
          const resolvedConfig =
            plugin.resolvedConfig ?? validatePluginConfig(plugin.manifest, plugin.config)
          plugin.resolvedConfig = resolvedConfig
          plugin.attempt += 1
          plugin.pendingCount = 0
          plugin.status = "starting"
          plugin.error = undefined
          this.abandonApplies(plugin, plugin.generation)
          this.disposePluginScope(plugin)
          this.scheduleApply(plugin, plugin.generation, plugin.attempt, resolvedConfig)
        } catch (error) {
          this.resetFailedStart(plugin, error)
          this.publish()
        } finally {
          plugin.restarting = false
        }
      }
    }
  }

  private disposePluginScope(plugin: RegisteredPlugin): void {
    const scope = plugin.scope
    plugin.scope = undefined
    scope?.[CONTEXT_INTERNALS].disposeScope()
  }

  private scheduleApply(
    plugin: RegisteredPlugin,
    generation: number,
    attempt: number,
    resolvedConfig: PluginConfig
  ): void {
    if (plugin.generation !== generation || !plugin.mounted || plugin.attempt !== attempt) return
    if (this.hasMissingRequiredServices(plugin)) {
      plugin.status = "waiting"
      plugin.pendingCount = 0
      this.publish()
      return
    }

    if (plugin.cleanup.size === 0) {
      this.applyAttempt(plugin, generation, attempt, resolvedConfig)
      return
    }

    plugin.status = "starting"
    plugin.error = undefined
    plugin.pendingCount += 1
    this.publish()

    const abandon = this.createApplyAbandon(plugin, generation, attempt)
    const mountTask: Promise<void> = (async () => {
      try {
        await Promise.race([this.waitForCleanup(plugin), abandon.signal])
        if (abandon.abandoned) return
        if (plugin.generation !== generation || !plugin.mounted || plugin.attempt !== attempt) {
          return
        }
        plugin.pendingCount = Math.max(0, plugin.pendingCount - 1)
        if (this.hasMissingRequiredServices(plugin)) {
          plugin.status = "waiting"
          this.publish()
          return
        }
        this.applyAttempt(plugin, generation, attempt, resolvedConfig)
      } catch (error) {
        if (abandon.abandoned) return
        if (plugin.generation === generation && plugin.attempt === attempt) {
          plugin.pendingCount = 0
          plugin.status = "failed"
          plugin.error = errorMessage(error)
          this.invalidateDependents(plugin.manifest.id)
          this.publish()
        }
      } finally {
        abandon.release()
      }
    })()
    this.pendingMounts.add(mountTask)
    void mountTask.finally(() => {
      this.pendingMounts.delete(mountTask)
    })
  }

  private applyAttempt(
    current: RegisteredPlugin,
    generation: number,
    attempt: number,
    resolvedConfig: PluginConfig
  ): void {
    if (current.generation !== generation || !current.mounted || current.attempt !== attempt) {
      return
    }

    const scopedServices = new Map<string, unknown>()
    const provided = new Set<string>()
    const scopedProviders: Array<{
      name: string
      raw: { [PLUGIN_SERVICE_SCOPE](c: Context, m: PluginManifest): unknown }
    }> = []

    for (const name of Object.keys(current.inject)) {
      const raw = this.context.get(name)
      if (raw == null) continue
      if (isScopedPluginService(raw)) {
        scopedProviders.push({ name, raw })
      } else {
        scopedServices.set(name, raw)
      }
    }

    const pluginCtx = this.context[CONTEXT_INTERNALS].createChildScope({
      scopedServices,
      onServicePublished: (name, value) => {
        if (value !== undefined && value !== null) provided.add(name)
      },
      onAsyncCleanup: (promise) => this.trackPluginCleanup(current, promise),
      onScopedError: (error) => {
        if (current.generation !== generation || current.attempt !== attempt || !current.mounted) {
          return
        }
        current.restarting = true
        try {
          current.attempt += 1
          current.pendingCount = 0
          this.abandonApplies(current, generation)
          this.disposePluginScope(current)
          current.status = "failed"
          current.error = errorMessage(error)
          this.invalidateDependents(current.manifest.id)
          this.publish()
        } finally {
          current.restarting = false
        }
      },
    })

    current.scope = pluginCtx

    let result: void | Promise<void>
    try {
      // Define lazy memoizing getters first so cross-service reads inside
      // `[PLUGIN_SERVICE_SCOPE]` observe sibling facades regardless of key order,
      // then materialize declared facades onto own data properties for O(1) reads.
      for (const { name, raw } of scopedProviders) {
        let materialized = false
        let value: unknown
        const resolveFacade = (): unknown => {
          if (!materialized) {
            materialized = true
            value = raw[PLUGIN_SERVICE_SCOPE](pluginCtx, current.manifest)
            scopedServices.set(name, value)
            Object.defineProperty(pluginCtx, name, {
              value,
              writable: true,
              enumerable: true,
              configurable: true,
            })
          }
          return value
        }
        Object.defineProperty(pluginCtx, name, {
          get: resolveFacade,
          enumerable: true,
          configurable: true,
        })
      }
      for (const { name } of scopedProviders) {
        Reflect.get(pluginCtx, name)
      }

      result = invokeExecutable(current.executable, pluginCtx, resolvedConfig)
    } catch (error) {
      if (current.generation === generation && current.attempt === attempt) {
        this.disposePluginScope(current)
        current.pendingCount = 0
        current.status = "failed"
        current.error = errorMessage(error)
        this.invalidateDependents(current.manifest.id)
        this.publish()
      }
      return
    }

    // A synchronous service publication inside `apply` may have triggered an
    // optional-dependency remount that already superseded this attempt.
    if (current.generation !== generation || current.attempt !== attempt || !current.mounted) {
      return
    }

    if (isPromiseLike(result)) {
      current.pendingCount += 1
      current.status = "starting"
      current.error = undefined
      this.publish()

      const abandon = this.createApplyAbandon(current, generation, attempt)
      const applyTask: Promise<void> = (async () => {
        try {
          await Promise.race([result, abandon.signal])
          if (abandon.abandoned) return
          if (
            current.generation !== generation ||
            current.attempt !== attempt ||
            !current.mounted
          ) {
            return
          }
          this.assertProvides(current, provided)
          current.pendingCount = Math.max(0, current.pendingCount - 1)
          current.status = current.pendingCount > 0 ? "starting" : "active"
          current.error = undefined
          this.publish()
        } catch (error) {
          if (
            abandon.abandoned ||
            current.generation !== generation ||
            current.attempt !== attempt ||
            !current.mounted
          ) {
            return
          }
          this.disposePluginScope(current)
          current.pendingCount = 0
          current.status = "failed"
          current.error = errorMessage(error)
          this.invalidateDependents(current.manifest.id)
          this.publish()
        } finally {
          abandon.release()
        }
      })()
      this.pendingApplies.add(applyTask)
      void applyTask.finally(() => {
        this.pendingApplies.delete(applyTask)
      })
      return
    }

    try {
      this.assertProvides(current, provided)
    } catch (error) {
      this.disposePluginScope(current)
      current.pendingCount = 0
      current.status = "failed"
      current.error = errorMessage(error)
      this.invalidateDependents(current.manifest.id)
      this.publish()
      return
    }

    current.status = "active"
    current.error = undefined
    this.publish()
  }

  private createApplyAbandon(
    plugin: RegisteredPlugin,
    generation: number,
    attempt: number
  ): ApplyAbandon {
    const { promise, resolve } = Promise.withResolvers<void>()
    const handle: ApplyAbandon = {
      plugin,
      generation,
      attempt,
      signal: promise,
      abandoned: false,
      abandon() {
        if (this.abandoned) return
        this.abandoned = true
        resolve()
      },
      release: () => {
        this.applyAbandons.delete(handle)
      },
    }
    this.applyAbandons.add(handle)
    return handle
  }

  private abandonApplies(plugin: RegisteredPlugin, generation?: number): void {
    for (const handle of Array.from(this.applyAbandons)) {
      if (handle.plugin !== plugin) continue
      if (generation !== undefined && handle.generation !== generation) continue
      handle.abandon()
    }
  }

  private releaseCleanupBucket(id: string, cleanup: Set<Promise<void>>): void {
    if (this.cleanupById.get(id) !== cleanup) return
    if (cleanup.size === 0) {
      this.cleanupById.delete(id)
      return
    }
    const epoch = this.cleanupEpoch.get(cleanup)
    const pending = Array.from(cleanup)
    const recycling = (async () => {
      await Promise.allSettled(pending)
      if (this.cleanupById.get(id) === cleanup && this.cleanupEpoch.get(cleanup) === epoch) {
        this.cleanupById.delete(id)
      }
    })()
    this.pendingCleanupRecycling.add(recycling)
    void recycling.then(
      () => this.pendingCleanupRecycling.delete(recycling),
      () => this.pendingCleanupRecycling.delete(recycling)
    )
  }

  unregister(id: string): void {
    const plugin = this.plugins.get(id)
    if (!plugin) return
    this.stop(id)
    this.unindexConsumers(plugin)
    this.plugins.delete(id)
    this.releaseCleanupBucket(id, plugin.cleanup)
    this.publish()
  }

  async unregisterAndWait(id: string): Promise<void> {
    const plugin = this.plugins.get(id)
    if (!plugin) return
    this.stop(id)
    await this.waitForCleanup(plugin)
    if (this.plugins.get(id) !== plugin) return
    this.unindexConsumers(plugin)
    this.plugins.delete(id)
    this.releaseCleanupBucket(id, plugin.cleanup)
    this.publish()
  }

  async stopAndWait(id: string, cascade = true): Promise<void> {
    this.stop(id, cascade)
    const plugin = this.plugins.get(id)
    if (!plugin) return
    await this.waitForCleanup(plugin)
  }

  start(id: string): void {
    if (this.disposed) throw new Error("Plugin runtime has been disposed")
    const plugin = this.plugins.get(id)
    if (!plugin) throw new Error(`Plugin not registered: ${id}`)
    if (
      plugin.mounted &&
      (plugin.status === "active" || plugin.status === "starting" || plugin.status === "waiting")
    ) {
      return
    }

    let resolvedConfig: PluginConfig
    try {
      for (const [dependency, range] of Object.entries(plugin.manifest.requires ?? {})) {
        const installed = this.plugins.get(dependency)
        if (
          !installed ||
          (installed.status !== "active" &&
            installed.status !== "starting" &&
            installed.status !== "waiting")
        ) {
          throw new PluginDependencyError(`Plugin dependency is not active: ${dependency}`)
        }
        if (!semver.satisfies(installed.manifest.version, range)) {
          throw new PluginDependencyError(
            `Plugin dependency ${dependency}@${installed.manifest.version} does not satisfy ${range}`
          )
        }
      }

      resolvedConfig = plugin.resolvedConfig ?? validatePluginConfig(plugin.manifest, plugin.config)
      plugin.resolvedConfig = resolvedConfig
    } catch (error) {
      this.resetFailedStart(plugin, error)
      this.publish()
      throw error
    }

    plugin.generation += 1
    plugin.attempt += 1
    plugin.pendingCount = 0
    plugin.error = undefined
    plugin.mounted = true
    this.disposePluginScope(plugin)
    this.scheduleApply(plugin, plugin.generation, plugin.attempt, resolvedConfig)
  }

  private async waitForCleanup(plugin: RegisteredPlugin): Promise<void> {
    while (plugin.cleanup.size > 0) {
      await Promise.allSettled(Array.from(plugin.cleanup))
    }
  }

  private resetFailedStart(plugin: RegisteredPlugin, error: unknown): void {
    plugin.mounted = false
    plugin.pendingCount = 0
    this.abandonApplies(plugin)
    this.disposePluginScope(plugin)
    plugin.status = error instanceof PluginDependencyError ? "registered" : "failed"
    plugin.error = error instanceof PluginDependencyError ? undefined : errorMessage(error)
    this.invalidateDependents(plugin.manifest.id)
  }

  async startAndWait(id: string, timeoutMs = 10_000): Promise<void> {
    this.start(id)
    const plugin = this.plugins.get(id)
    if (!plugin) throw new Error(`Plugin not registered: ${id}`)
    if (plugin.status === "active") return
    if (plugin.status === "failed") throw new Error(plugin.error ?? `Plugin failed: ${id}`)

    const generation = plugin.generation

    const { promise, resolve, reject } = Promise.withResolvers<void>()
    let unsubscribe = () => {}
    let settled = false
    const settle = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubscribe()
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      if (settled) return
      if (plugin.generation !== generation || !plugin.mounted) {
        settle(new Error(`Plugin ${id} was stopped during startup`))
        return
      }
      const missing = this.missingInjectedServices(plugin)
      const message =
        missing.length > 0
          ? `Plugin startup timed out waiting for services (${missing.join(", ")}): ${id}`
          : `Plugin startup timed out: ${id}`
      plugin.generation += 1
      plugin.mounted = false
      plugin.pendingCount = 0
      this.abandonApplies(plugin, generation)
      this.disposePluginScope(plugin)
      plugin.status = "failed"
      plugin.error = message
      this.invalidateDependents(plugin.manifest.id)
      settle(new Error(message))
      this.publish()
    }, timeoutMs)

    const check = () => {
      if (settled) return
      const current = this.plugins.get(id)
      if (!current || current !== plugin || plugin.generation !== generation) {
        settle(new Error(`Plugin ${id} was stopped during startup`))
        return
      }
      if (current.status === "active") {
        settle()
      } else if (current.status === "failed") {
        settle(new Error(current.error ?? `Plugin failed: ${id}`))
      } else if (current.status === "disabled") {
        settle(new Error(`Plugin was disabled during startup: ${id}`))
      }
    }

    unsubscribe = this.subscribe(check)
    check()
    await promise
  }

  async flush(): Promise<void> {
    while (true) {
      await Promise.resolve()
      const pending = this.pendingWork()
      if (pending.length === 0) break
      await Promise.allSettled(pending)
    }
  }

  private pendingWork(): Promise<void>[] {
    return [
      ...this.pendingMounts,
      ...this.pendingApplies,
      ...this.pendingCleanupRecycling,
      ...Array.from(this.cleanupById.values(), (cleanup) => Array.from(cleanup)).flat(),
    ]
  }

  private trackPluginCleanup(plugin: RegisteredPlugin, promise: PromiseLike<unknown>): void {
    const tracked: Promise<void> = Promise.resolve(promise).then(
      () => {
        plugin.cleanup.delete(tracked)
      },
      () => {
        plugin.cleanup.delete(tracked)
      }
    )
    plugin.cleanup.add(tracked)
  }

  private invalidateDependents(id: string, version?: string): void {
    for (const dependent of this.plugins.values()) {
      if (dependent.manifest.id === id || !dependent.mounted) continue
      const range = dependent.manifest.requires?.[id]
      if (!range) continue
      if (version !== undefined && semver.satisfies(version, range)) continue
      this.stop(dependent.manifest.id)
    }
  }

  stop(id: string, cascade = true): void {
    const plugin = this.plugins.get(id)
    if (!plugin || (plugin.status === "disabled" && !plugin.scope && !plugin.mounted)) return
    plugin.generation += 1
    plugin.mounted = false
    plugin.pendingCount = 0
    plugin.status = "disabled"
    plugin.error = undefined
    this.abandonApplies(plugin)
    const scope = plugin.scope
    plugin.scope = undefined
    try {
      if (cascade) {
        for (const dependent of this.plugins.values()) {
          if (dependent.manifest.id !== id && dependent.manifest.requires?.[id]) {
            this.stop(dependent.manifest.id)
          }
        }
      }
    } finally {
      try {
        scope?.[CONTEXT_INTERNALS].disposeScope()
      } finally {
        this.publish()
      }
    }
  }

  get(id: string): PluginState | undefined {
    const plugin = this.plugins.get(id)
    return plugin ? toState(plugin) : undefined
  }

  getSnapshot(): readonly PluginState[] {
    if (this.snapshotDirty) {
      this.snapshotDirty = false
      this.cachedSnapshot = Array.from(this.plugins.values(), toState).sort((a, b) =>
        a.manifest.name.localeCompare(b.manifest.name)
      )
    }
    return this.cachedSnapshot
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  missingServices(id: string): readonly string[] {
    const plugin = this.plugins.get(id)
    return plugin ? this.missingInjectedServices(plugin) : []
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.disposed = true
    this.disposal = (async () => {
      try {
        const removals = Array.from(this.plugins.keys(), (id) => this.unregisterAndWait(id))
        await Promise.allSettled(removals)
        await this.flush()
      } finally {
        await this.context.stop()
      }
    })()
    return this.disposal
  }

  private hasMissingRequiredServices(plugin: RegisteredPlugin): boolean {
    for (let i = 0; i < plugin.requiredServices.length; i++) {
      if (this.context.get(plugin.requiredServices[i]!) == null) return true
    }
    return false
  }

  private missingInjectedServices(plugin: RegisteredPlugin): string[] {
    const missing: string[] = []
    for (let i = 0; i < plugin.requiredServices.length; i++) {
      const name = plugin.requiredServices[i]!
      if (this.context.get(name) == null) missing.push(name)
    }
    return missing
  }

  private assertProvides(plugin: RegisteredPlugin, provided: ReadonlySet<string>): void {
    for (const name of plugin.manifest.provides ?? []) {
      if (provided.has(name) && this.context.get(name) != null) continue
      throw new Error(`Plugin ${plugin.manifest.id} did not provide declared service: ${name}`)
    }
  }

  /** Coalesce synchronous state notifications inside a bulk mutation. */
  batch<T>(fn: () => T): T {
    this.publishBatchDepth += 1
    try {
      return fn()
    } finally {
      this.publishBatchDepth -= 1
      if (this.publishBatchDepth === 0 && this.publishDirty) {
        this.publishDirty = false
        this.notifyListeners()
      }
    }
  }

  private publish(): void {
    this.snapshotDirty = true
    if (this.publishBatchDepth > 0) {
      this.publishDirty = true
      return
    }
    this.notifyListeners()
  }

  private notifyListeners(): void {
    if (this.listeners.size === 0) return
    for (const listener of Array.from(this.listeners)) {
      try {
        listener()
      } catch (error) {
        console.error("[orahako] Plugin runtime state listener failed:", error)
      }
    }
  }
}

function toState(plugin: RegisteredPlugin): PluginState {
  return {
    manifest: plugin.manifest,
    source: plugin.source,
    status: plugin.status,
    ...(plugin.error !== undefined ? { error: plugin.error } : {}),
  }
}
