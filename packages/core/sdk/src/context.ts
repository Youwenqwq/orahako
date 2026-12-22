import type { OrahakoEventMap, OrahakoServiceMap } from "./services"

export type Disposable = () => unknown
export type DisposableLike = Disposable | { dispose: () => unknown }

export interface EventOptions {
  readonly prepend?: boolean
}

export interface ChildScopeOptions {
  readonly scopedServices?: ReadonlyMap<string, unknown>
  readonly onServicePublished?: (name: string, value: unknown) => void
  readonly onAsyncCleanup?: (promise: PromiseLike<unknown>) => void
  readonly onScopedError?: (error: unknown) => void
}

export type ServiceChangeObserver = (name: string, nextValue: unknown, prevValue: unknown) => void

export const CONTEXT_PIPELINE: unique symbol = Symbol.for("orahako.context.pipeline")
export const CONTEXT_INTERNALS: unique symbol = Symbol.for("orahako.context.internals")

interface EventRecord {
  readonly name: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly listener: (...args: any[]) => unknown
  readonly owner: Context
}

interface RootContextState {
  readonly services: Map<string, { value: unknown; owner: Context }>
  readonly events: Map<string, EventRecord[]>
  readonly serviceObservers: Set<ServiceChangeObserver>
  readonly children: Set<Context>
}

export interface ContextInternals {
  createChildScope(options?: ChildScopeOptions): Context
  disposeScope(): void
  observeServices(observer: ServiceChangeObserver): () => void
  memoizeFacade<T>(serviceName: string, rawService: object, factory: () => T): T
  captureDisposables<T>(fn: () => T): {
    readonly value?: T
    readonly error?: unknown
    readonly hasError: boolean
    readonly disposables: readonly (() => void)[]
  }
  reportError(error: unknown): void
  readonly isDisposed: boolean
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  )
}

function removeFirst<T>(list: T[], target: T): boolean {
  const index = list.indexOf(target)
  if (index < 0) return false
  list.splice(index, 1)
  return true
}

function ensureServiceAccessor(name: string): void {
  if (name in Context.prototype) return
  Object.defineProperty(Context.prototype, name, {
    configurable: true,
    enumerable: false,
    get(this: Context): unknown {
      return this.get(name)
    },
  })
}

export type Events = OrahakoEventMap

// Declaration merge so `Context` carries every augmented service property on `OrahakoServiceMap`.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface Context extends OrahakoServiceMap {}

/**
 * Lightweight, proxy-free plugin and service context.
 *
 * Root services live in a shared `Map`; child plugin scopes bind declared
 * facades directly as own properties (zero Proxy traps, zero stack captures)
 * and automatically release their listeners, services, and `effect` disposers
 * when torn down.
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Context {
  readonly root: Context
  private readonly isRoot: boolean
  private readonly rootState: RootContextState
  private readonly scopedServices?: ReadonlyMap<string, unknown>
  private readonly onServicePublished?: (name: string, value: unknown) => void
  private readonly onAsyncCleanup?: (promise: PromiseLike<unknown>) => void
  private readonly onScopedError?: (error: unknown) => void
  private readonly disposables: Array<() => void> = []
  private readonly captureStack: Array<Array<() => void>> = []
  private readonly ownedEvents = new Set<EventRecord>()
  private facadeCache?: Map<string, { raw: object; facade: unknown }>
  private disposed = false

  readonly [CONTEXT_INTERNALS]: ContextInternals

  constructor(rootState?: RootContextState, root?: Context, options?: ChildScopeOptions) {
    if (rootState && root) {
      this.isRoot = false
      this.rootState = rootState
      this.root = root
      this.scopedServices = options?.scopedServices
      this.onServicePublished = options?.onServicePublished
      this.onAsyncCleanup = options?.onAsyncCleanup
      this.onScopedError = options?.onScopedError
      this.rootState.children.add(this)
      if (options?.scopedServices) {
        for (const [name, value] of options.scopedServices) {
          Object.defineProperty(this, name, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
          })
        }
      }
    } else {
      this.isRoot = true
      this.root = this
      this.rootState = {
        services: new Map(),
        events: new Map(),
        serviceObservers: new Set(),
        children: new Set(),
      }
    }

    this[CONTEXT_INTERNALS] = {
      createChildScope: (childOptions) => new Context(this.rootState, this.root, childOptions),
      disposeScope: () => this.disposeInternal(),
      observeServices: (observer) => {
        this.rootState.serviceObservers.add(observer)
        return () => {
          this.rootState.serviceObservers.delete(observer)
        }
      },
      memoizeFacade: <T>(serviceName: string, rawService: object, factory: () => T): T => {
        this.facadeCache ??= new Map()
        const cached = this.facadeCache.get(serviceName)
        if (cached && cached.raw === rawService) {
          return cached.facade as T
        }
        const created = factory()
        this.facadeCache.set(serviceName, { raw: rawService, facade: created })
        return created
      },
      captureDisposables: <T>(fn: () => T) => {
        const frame: Array<() => void> = []
        this.captureStack.push(frame)
        try {
          const value = fn()
          return { value, hasError: false, disposables: frame }
        } catch (error) {
          return { error, hasError: true, disposables: frame }
        } finally {
          this.captureStack.pop()
        }
      },
      reportError: (error: unknown) => {
        this.onScopedError?.(error)
      },
      get isDisposed() {
        return false
      },
    }
    Object.defineProperty(this[CONTEXT_INTERNALS], "isDisposed", {
      get: () => this.disposed,
    })
  }

  get<K extends Extract<keyof OrahakoServiceMap, string>>(name: K): OrahakoServiceMap[K] | undefined
  get(name: string): unknown
  get(name: string): unknown {
    if (this.scopedServices?.has(name)) {
      return this.scopedServices.get(name)
    }
    return this.rootState.services.get(name)?.value
  }

  set<K extends Extract<keyof OrahakoServiceMap, string>>(
    name: K,
    value: OrahakoServiceMap[K] | { readonly [key: symbol]: unknown } | undefined
  ): () => void
  set(name: string, value: unknown): () => void
  set(name: string, value: unknown): () => void {
    // Disposed scopes must never publish or delete services: a late continuation
    // (e.g. an abandoned async apply) could otherwise wipe a newer generation's service.
    if (this.disposed) return () => {}

    const normalized = value ?? undefined
    const existing = this.rootState.services.get(name)
    if (normalized === undefined) {
      if (!existing || (!this.isRoot && existing.owner !== this)) return () => {}
      this.removeServiceEntry(name, existing)
      return () => {}
    }

    if (existing !== undefined && existing.value !== undefined) {
      if (existing.value === normalized) return () => {}
      throw new Error(`service ${name} has been registered`)
    }

    ensureServiceAccessor(name)
    this.rootState.services.set(name, { value: normalized, owner: this })
    try {
      this.onServicePublished?.(name, normalized)
    } catch (error) {
      console.error(`[orahako] onServicePublished callback failed for "${name}":`, error)
    }

    let removeScopeCleanup: (() => void) | undefined
    if (!this.isRoot) {
      const cleanup = () => {
        const current = this.rootState.services.get(name)
        if (current && current.value === normalized && current.owner === this) {
          this.removeServiceEntry(name, current)
        }
      }
      this.disposables.push(cleanup)
      removeScopeCleanup = () => {
        removeFirst(this.disposables, cleanup)
      }
    }

    this.notifyServiceObservers(name, normalized, existing?.value)

    let released = false
    return () => {
      if (released) return
      released = true
      removeScopeCleanup?.()
      const current = this.rootState.services.get(name)
      if (current && current.value === normalized && current.owner === this) {
        this.removeServiceEntry(name, current)
      }
    }
  }

  effect<T extends DisposableLike>(callback: (ctx: this) => T): T
  effect<T extends DisposableLike, R>(callback: (ctx: this, config: R) => T, config: R): T
  effect<T extends DisposableLike, R>(callback: (ctx: this, config?: R) => T, config?: R): T {
    if (this.disposed) {
      throw new Error("cannot create effect on inactive context")
    }
    const result = callback(this, config)
    let cleaned = false

    if (typeof result === "function") {
      const entry = () => {
        if (cleaned) return
        cleaned = true
        removeFirst(this.disposables, entry)
        const out = result()
        if (isPromiseLike(out)) this.onAsyncCleanup?.(out)
        return out
      }
      this.disposables.push(entry)
      this.captureStack[this.captureStack.length - 1]?.push(entry)
      return entry as T
    }

    if (result !== null && typeof result === "object" && typeof result.dispose === "function") {
      const original = result.dispose.bind(result)
      const entry = () => {
        if (cleaned) return
        cleaned = true
        removeFirst(this.disposables, entry)
        const out = original()
        if (isPromiseLike(out)) this.onAsyncCleanup?.(out)
        return out
      }
      result.dispose = entry
      this.disposables.push(entry)
      this.captureStack[this.captureStack.length - 1]?.push(entry)
    }

    return result
  }

  on<K extends keyof OrahakoEventMap & string>(
    name: K,
    listener: OrahakoEventMap[K],
    options?: boolean | EventOptions
  ): () => boolean
  on(
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (...args: any[]) => unknown,
    options?: boolean | EventOptions
  ): () => boolean
  on(
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (...args: any[]) => unknown,
    options?: boolean | EventOptions
  ): () => boolean {
    if (this.disposed) return () => false
    const prepend = typeof options === "object" && options !== null && Boolean(options.prepend)

    if (name === "dispose") {
      let active = true
      const run = () => {
        if (!active) return
        active = false
        const out = listener()
        if (isPromiseLike(out)) this.onAsyncCleanup?.(out)
      }
      if (prepend) this.disposables.unshift(run)
      else this.disposables.push(run)
      this.captureStack[this.captureStack.length - 1]?.push(run)
      return () => {
        if (!active) return false
        active = false
        return removeFirst(this.disposables, run)
      }
    }

    const record: EventRecord = { name, listener, owner: this }
    let list = this.rootState.events.get(name)
    if (!list) {
      list = []
      this.rootState.events.set(name, list)
    }
    if (prepend) list.unshift(record)
    else list.push(record)
    this.ownedEvents.add(record)

    return () => this.removeEventRecord(record)
  }

  once<K extends keyof OrahakoEventMap & string>(
    name: K,
    listener: OrahakoEventMap[K],
    options?: boolean | EventOptions
  ): () => boolean
  once(
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (...args: any[]) => unknown,
    options?: boolean | EventOptions
  ): () => boolean
  once(
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (...args: any[]) => unknown,
    options?: boolean | EventOptions
  ): () => boolean {
    const off = this.on(
      name,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (...args: any[]) => {
        off()
        return listener(...args)
      },
      options
    )
    return off
  }

  off<K extends keyof OrahakoEventMap & string>(name: K, listener: OrahakoEventMap[K]): boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  off(name: string, listener: (...args: any[]) => unknown): boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  off(name: string, listener: (...args: any[]) => unknown): boolean {
    const list = this.rootState.events.get(name)
    if (!list) return false
    const match = list.find(
      (entry) => entry.listener === listener && (this.isRoot || entry.owner === this)
    )
    return match ? this.removeEventRecord(match) : false
  }

  emit<K extends keyof OrahakoEventMap & string>(
    name: K,
    ...args: Parameters<OrahakoEventMap[K]>
  ): void
  emit(name: string, ...args: unknown[]): void
  emit(name: string, ...args: unknown[]): void {
    if (this.disposed) return
    const list = this.rootState.events.get(name)
    if (!list || list.length === 0) return
    for (const entry of Array.from(list)) {
      try {
        entry.listener(...args)
      } catch (error) {
        console.error(`[orahako] Event listener failed for "${name}":`, error)
      }
    }
  }

  async [CONTEXT_PIPELINE]<T>(name: string, initial: T, ...rest: unknown[]): Promise<T> {
    if (this.disposed) return initial
    const list = this.rootState.events.get(name)
    if (!list || list.length === 0) return initial
    let current = initial
    for (const entry of Array.from(list)) {
      const replacement = await entry.listener(current, ...rest)
      if (replacement !== undefined) {
        current = replacement as T
      }
    }
    return current
  }

  /** Creates an inline disposable child scope (used in standalone SDK tests). */
  plugin(callback: (ctx: Context) => void): { dispose(): void } {
    const child = new Context(this.rootState, this.root)
    callback(child)
    return {
      dispose: () => child.disposeInternal(),
    }
  }

  async start(): Promise<void> {
    this.disposed = false
  }

  async stop(): Promise<void> {
    for (const child of Array.from(this.rootState.children)) {
      child.disposeInternal()
    }
    this.disposeInternal()
  }

  private removeServiceEntry(name: string, entry: { value: unknown }): void {
    this.rootState.services.delete(name)
    this.notifyServiceObservers(name, undefined, entry.value)
  }

  private notifyServiceObservers(name: string, next: unknown, prev: unknown): void {
    for (const observer of Array.from(this.rootState.serviceObservers)) {
      try {
        observer(name, next, prev)
      } catch (error) {
        console.error(`[orahako] Service observer failed for "${name}":`, error)
      }
    }
  }

  private removeEventRecord(record: EventRecord): boolean {
    const list = this.rootState.events.get(record.name)
    record.owner.ownedEvents.delete(record)
    if (!list) return false
    const removed = removeFirst(list, record)
    if (list.length === 0) {
      this.rootState.events.delete(record.name)
    }
    return removed
  }

  private disposeInternal(): void {
    if (this.disposed) return
    this.disposed = true
    this.rootState.children.delete(this)

    for (const record of Array.from(this.ownedEvents)) {
      this.removeEventRecord(record)
    }
    this.facadeCache?.clear()

    const pendingDisposers = this.disposables.splice(0)
    for (const dispose of pendingDisposers) {
      try {
        const out = dispose()
        if (isPromiseLike(out)) this.onAsyncCleanup?.(out)
      } catch {
        // Individual disposer errors must not prevent sibling resources from releasing.
      }
    }
  }
}
