import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
}))

vi.mock("sonner", () => ({ toast: toastMocks }))
import {
  DEFAULT_TTL_MS,
  LONG_TTL_MS,
  notificationRegistryRuntimePlugin,
  providerRegistryRuntimePlugin,
  providerRuntimePlugin,
  queryRuntimePlugin,
  sessionRuntimePlugin,
} from "@orahako/academic-runtime"
import {
  defineSchoolProvider,
  ProviderError,
  ProviderErrorCode,
  type AuthSlice,
  type AuthStatus,
  type SchoolProvider,
} from "@orahako/academic-sdk"
import { PluginRuntime } from "@orahako/kernel"
import { StatelessHttpService } from "@orahako/runtime-http"
import { i18nRegistryPlugin } from "@orahako/runtime-i18n"
import { navigationRuntimePlugin, routerRuntimePlugin } from "@orahako/runtime-router"
import {
  ContributionOutlet,
  slotRegistryPlugin,
  type PluginSlotRegistry,
} from "@orahako/runtime-slots"
import { NamespacedStorageService } from "@orahako/runtime-storage"
import { uiRegistryPlugin } from "@orahako/runtime-ui"
import {
  createMemoryBlobStorage,
  definePlugin,
  PLUGIN_API_VERSION,
  registerNativeHostBridge,
  WEB_HOST_BRIDGE,
  type PluginI18nRegistryService,
  type PluginKeyValueStorage,
  type PluginRouterService,
} from "@orahako/sdk"
import { Card, CardContent, TooltipProvider } from "@orahako/ui-primitives"
import {
  AUTH_UI_PLUGIN_ID,
  authUiPlugin,
  formatRateLimitMessage,
  formatRetryDuration,
  rememberedCredentialsStore,
  REMEMBERED_PASSWORD_ARTIFACT,
  REMEMBERED_USERNAME_ARTIFACT,
} from "../src"
import type { AccountActionsInject } from "../src/components"
import type { LoginPageInject } from "../src/login-page"

class MiniDomNode {
  readonly nodeType: number
  readonly nodeName: string
  readonly tagName?: string
  readonly namespaceURI = "http://www.w3.org/1999/xhtml"
  readonly childNodes: MiniDomNode[] = []
  parentNode: MiniDomNode | null = null
  ownerDocument: MiniDomNode | null = null
  defaultView: unknown = undefined
  activeElement: unknown = null
  nodeValue?: string
  readonly style: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  private rawText = ""

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    if (nodeType === 1) this.tagName = nodeName
  }

  get firstChild(): MiniDomNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MiniDomNode | null {
    if (!this.parentNode) return null
    const index = this.parentNode.childNodes.indexOf(this)
    return index >= 0 ? (this.parentNode.childNodes[index + 1] ?? null) : null
  }

  appendChild(child: MiniDomNode): MiniDomNode {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: MiniDomNode, before: MiniDomNode | null): MiniDomNode {
    if (!before) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    const index = this.childNodes.indexOf(before)
    child.parentNode = this
    if (index >= 0) this.childNodes.splice(index, 0, child)
    else this.childNodes.push(child)
    return child
  }

  removeChild(child: MiniDomNode): MiniDomNode {
    const index = this.childNodes.indexOf(child)
    if (index >= 0) {
      this.childNodes.splice(index, 1)
      child.parentNode = null
    }
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  addEventListener(): void {}
  removeEventListener(): void {}
  closest(): MiniDomNode | null {
    return null
  }
  blur(): void {}
  focus(): void {}

  set textContent(value: string) {
    this.childNodes.length = 0
    this.rawText = String(value)
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ""
    if (this.nodeType === 8) return ""
    if (this.childNodes.length === 0) return this.rawText
    return this.childNodes.map((child) => child.textContent).join("")
  }
}

interface MiniDomHarness {
  readonly container: MiniDomNode
  render(node: ReactNode): Promise<void>
  unmount(): Promise<void>
}

function mountMiniDom(): MiniDomHarness {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT

  const fakeWin = {
    event: undefined,
    HTMLIFrameElement: class {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: { pathname: "/", search: "", reload: vi.fn() },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  }
  const doc = new MiniDomNode(9, "#document")
  doc.defaultView = fakeWin
  const docWithFactories = Object.assign(doc, {
    createElement(tag: string) {
      const el = new MiniDomNode(1, tag.toUpperCase())
      el.ownerDocument = docWithFactories
      return el
    },
    createElementNS(_ns: string, tag: string) {
      return docWithFactories.createElement(tag)
    },
    createTextNode(text: string) {
      const node = new MiniDomNode(3, "#text")
      node.nodeValue = String(text)
      node.ownerDocument = docWithFactories
      return node
    },
    createComment(text: string) {
      const node = new MiniDomNode(8, "#comment")
      node.nodeValue = String(text)
      node.ownerDocument = docWithFactories
      return node
    },
  })

  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as Record<string, unknown>).HTMLElement = MiniDomNode
  ;(globalThis as Record<string, unknown>).window = fakeWin
  ;(globalThis as Record<string, unknown>).document = docWithFactories

  const container = docWithFactories.createElement("div")
  const root = createRoot(container as never)

  return {
    container,
    async render(node: React.ReactNode) {
      await act(async () => {
        root.render(node)
      })
    },
    async unmount() {
      await act(async () => {
        root.unmount()
      })
      ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement
      ;(globalThis as Record<string, unknown>).window = prevWindow
      ;(globalThis as Record<string, unknown>).document = prevDocument
    },
  }
}

function findNodes(root: MiniDomNode, predicate: (node: MiniDomNode) => boolean): MiniDomNode[] {
  const results: MiniDomNode[] = []
  const visit = (node: MiniDomNode) => {
    if (predicate(node)) results.push(node)
    for (const child of node.childNodes) visit(child)
  }
  visit(root)
  return results
}

function getReactProps(node: MiniDomNode): Record<string, unknown> {
  for (const key of Object.keys(node)) {
    if (key.startsWith("__reactProps$")) {
      const value: unknown = Reflect.get(node, key)
      if (typeof value === "object" && value !== null) return value as Record<string, unknown>
    }
  }
  return {}
}

let activeUnmount: (() => Promise<void>) | undefined

function registerAuthBridge(native: boolean): void {
  registerNativeHostBridge({
    ...WEB_HOST_BRIDGE,
    isNative: native,
    platform: native ? "android" : "web",
  })
}

afterEach(async () => {
  registerNativeHostBridge(null)
  vi.useRealTimers()
  if (activeUnmount) {
    const fn = activeUnmount
    activeUnmount = undefined
    await fn()
  }
  toastMocks.error.mockClear()
  toastMocks.info.mockClear()
  toastMocks.success.mockClear()
})

function createMemoryStorage(): PluginKeyValueStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value)
    },
    removeItem: async (key) => {
      map.delete(key)
    },
  }
}

function setupAuthRuntime(options?: {
  initialHref?: string
  checkAuthStatus?: () => Promise<AuthStatus>
  warmup?: () => Promise<void>
  reloginResult?: boolean
  relogin?: () => Promise<boolean>
  canRemember?: boolean
  auth?: Partial<AuthSlice>
}) {
  const localBackend = createMemoryStorage()
  const secureBackend = createMemoryStorage()
  const runtime = new PluginRuntime()
  runtime.context.set(
    "storage",
    new NamespacedStorageService({
      local: localBackend,
      secure: secureBackend,
    })
  )
  runtime.context.set("http", new StatelessHttpService())

  const checkAuthStatus = options?.checkAuthStatus ?? (async () => ({ authenticated: true }))
  const warmup = options?.warmup ?? vi.fn(async () => {})
  const logoutSpy = vi.fn(async () => {})
  const loginStep1Spy = vi.fn(async (input: { username: string; password: string }) => ({
    authenticated: input.password === "good-pass",
    needsMfa: input.password === "mfa-pass",
    username: input.username,
    credential: input.password === "good-pass" ? "issued-ticket" : undefined,
  }))

  const mockSchoolProvider: SchoolProvider = defineSchoolProvider({
    id: "demo",
    name: "示例大学",
    timeZone: "Asia/Shanghai",
    warmup,
    async initialize() {},
    async reset() {},
    async logout() {
      await logoutSpy()
      runtime.context.get("session")?.clearCredential("demo")
    },
    async dispose() {},
    async relogin() {
      if (options?.relogin) return options.relogin()
      return options?.reloginResult ?? true
    },
    slices: {
      auth: {
        async prepareLogin() {},
        async resetLoginSession() {},
        async login() {},
        loginStep1: loginStep1Spy,
        checkAuthStatus,
        isAuthenticated: () =>
          Boolean(runtime.context.get("session")?.getSnapshot().isAuthenticated),
        getCaptchaUrl: () => "data:image/png;base64,AAAA",
        checkCaptchaNeeded: async (u) => u === "need-captcha",
        requestMfaCode: async (input) => ({
          method: input.method,
          methodCode: "MC-INLINE-1",
          mobileHint: "138****0000",
          username: input.username,
        }),
        submitMfaCode: async () => "mfa-ticket",
        ...options?.auth,
      },
      studentProfile: {
        getStudentInfo: async () => ({
          name: "李青橙",
          studentId: "20260001",
          department: "信息科学与工程学院",
          major: "计算机科学与技术",
        }),
      },
    },
  })

  const otherLogoutSpy = vi.fn(async () => {})
  const otherSchoolProvider: SchoolProvider = defineSchoolProvider({
    id: "other",
    name: "第二大学",
    timeZone: "Asia/Shanghai",
    async initialize() {},
    async reset() {},
    async logout() {
      await otherLogoutSpy()
      runtime.context.get("session")?.clearCredential("other")
    },
    async dispose() {},
    async relogin() {
      return false
    },
    slices: {},
  })

  const schoolPlugin = definePlugin({
    manifest: {
      id: "demo.provider",
      name: "Demo Provider",
      version: "1.0.0",
      apiVersion: PLUGIN_API_VERSION,
      kind: "provider",
      entry: "index.js",
      inject: ["providers"],
    },
    inject: ["providers"] as const,
    apply(ctx) {
      ctx.providers.registerProvider("demo", () => mockSchoolProvider)
      ctx.providers.registerProvider("other", () => otherSchoolProvider)
    },
  })

  const pagesPlugin = definePlugin({
    manifest: {
      id: "demo.pages",
      name: "Demo Pages",
      version: "1.0.0",
      apiVersion: PLUGIN_API_VERSION,
      kind: "feature",
      providerIndependent: true,
      entry: "index.js",
      inject: ["ui"],
    },
    inject: ["ui"] as const,
    apply(ctx) {
      ctx.ui.registerPage(
        { id: "overview", route: "overview", requiresProvider: true, primary: true },
        () => <div>OverviewContent</div>
      )
      ctx.ui.registerPage({ id: "settings", route: "settings", requiresProvider: false }, () => (
        <div>SettingsContent</div>
      ))
      ctx.ui.registerPage(
        { id: "student-info", route: "student-info", requiresProvider: true },
        () => <div>StudentInfoPage</div>
      )
    },
  })

  const plugins = [
    slotRegistryPlugin,
    uiRegistryPlugin,
    i18nRegistryPlugin,
    routerRuntimePlugin,
    navigationRuntimePlugin,
    providerRegistryRuntimePlugin,
    sessionRuntimePlugin,
    providerRuntimePlugin,
    queryRuntimePlugin,
    notificationRegistryRuntimePlugin,
    schoolPlugin,
    pagesPlugin,
  ]

  for (const p of plugins) {
    if (p.manifest.id === routerRuntimePlugin.manifest.id) {
      runtime.register(p, "builtin", { initialHref: options?.initialHref ?? "/?route=overview" })
    } else if (p.manifest.id === queryRuntimePlugin.manifest.id) {
      runtime.register(p, "builtin", { policies: {} })
    } else if (
      p.manifest.id === sessionRuntimePlugin.manifest.id ||
      p.manifest.id === providerRuntimePlugin.manifest.id
    ) {
      runtime.register(p, "builtin", { defaultSchoolId: "demo" })
    } else {
      runtime.register(p, "builtin")
    }
    runtime.start(p.manifest.id)
  }

  runtime.register(authUiPlugin, "builtin", {
    nativeRetryDelayMs: 5,
    canRemember: options?.canRemember ?? true,
  })
  runtime.start(AUTH_UI_PLUGIN_ID)
  expect(runtime.context.get("query")!.policy("student-info")).toEqual({
    ttl: LONG_TTL_MS,
    persist: true,
  })

  return {
    runtime,
    localBackend,
    secureBackend,
    warmup,
    logoutSpy,
    loginStep1Spy,
    mockSchoolProvider,
  }
}

async function renderLoginPage(dom: MiniDomHarness, runtime: PluginRuntime): Promise<void> {
  const slots = runtime.context.get("slots") as PluginSlotRegistry
  const ui = runtime.context.get("ui")!
  const i18n = runtime.context.get("i18n") as PluginI18nRegistryService
  const session = runtime.context.get("session")!
  await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
  const loginPage = ui
    .getSnapshot()
    .pages.find((page) => page.pluginId === AUTH_UI_PLUGIN_ID && page.id === "login")!
  await dom.render(<ContributionOutlet entry={loginPage} slots={slots} i18n={i18n} />)
}

async function fillLoginCredentials(
  dom: MiniDomHarness,
  username: string,
  password: string
): Promise<void> {
  const usernameInput = findNodes(
    dom.container,
    (node) => getReactProps(node).id === "orahako-login-username"
  )[0]!
  const passwordInput = findNodes(
    dom.container,
    (node) => getReactProps(node).id === "orahako-login-password"
  )[0]!
  await act(async () => {
    ;(getReactProps(usernameInput).onChange as (event: { target: { value: string } }) => void)({
      target: { value: username },
    })
    ;(getReactProps(passwordInput).onChange as (event: { target: { value: string } }) => void)({
      target: { value: password },
    })
  })
}

async function submitLogin(dom: MiniDomHarness): Promise<void> {
  const form = findNodes(dom.container, (node) => node.tagName === "FORM")[0]!
  await act(async () => {
    ;(getReactProps(form).onSubmit as (event: { preventDefault(): void }) => void)({
      preventDefault() {},
    })
  })
}

describe("@orahako/plugin-ui-auth stores", () => {
  it("formats provider-declared interval and window retry durations", () => {
    const translate = (key: string, params?: Readonly<Record<string, string | number>>) =>
      `${key}:${JSON.stringify(params)}`
    expect(
      formatRateLimitMessage({ retryAfterMs: 45_000, reason: "interval" }, translate, "win", "int")
    ).toBe('int:{"seconds":45}')
    expect(
      formatRateLimitMessage({ retryAfterMs: 700_000, reason: "window" }, translate, "win", "int")
    ).toBe('win:{"minutes":11,"seconds":"40"}')
    expect(formatRetryDuration(700_000)).toEqual({ minutes: 11, seconds: 40 })
  })

  it("persists remembered credentials per school in scoped secure storage", async () => {
    const local = createMemoryStorage()
    const secure = createMemoryStorage()
    const store = rememberedCredentialsStore.create({
      local,
      secure,
      blobs: createMemoryBlobStorage(),
    })

    store.actions.save("demo", { username: "20260001", password: "secret" })
    expect(store.source.getSnapshot().bySchool.demo).toEqual({
      username: "20260001",
      password: "secret",
    })

    await vi.waitFor(async () => {
      const raw = await secure.getItem("remembered-credentials")
      expect(raw).toContain("20260001")
    })
    expect(await local.getItem("remembered-credentials")).toBeNull()

    store.actions.remove("demo")
    expect(store.source.getSnapshot().bySchool.demo).toBeUndefined()
    store.dispose()
  })
})

describe("@orahako/plugin-ui-auth startup observer, login gate & slot contributions", () => {
  it("redirects unauthenticated users away from provider-requiring pages to login, while allowing requiresProvider: false pages", async () => {
    const env1 = setupAuthRuntime({ initialHref: "/?route=overview" })
    const router1 = env1.runtime.context.get("router") as PluginRouterService

    await vi.waitFor(() => {
      expect(router1.current.getSnapshot().route).toBe("login")
    })
    const query1 = env1.runtime.context.get("query")!
    env1.runtime.stop(AUTH_UI_PLUGIN_ID)
    expect(query1.policy("student-info")).toEqual({ ttl: DEFAULT_TTL_MS, persist: false })
    env1.runtime.dispose()

    const env2 = setupAuthRuntime({ initialHref: "/?route=settings" })
    const router2 = env2.runtime.context.get("router") as PluginRouterService
    await vi.waitFor(() => {
      expect(env2.runtime.context.get("session")?.getSnapshot().hasHydrated).toBe(true)
    })
    expect(router2.current.getSnapshot().route).toBe("settings")
    env2.runtime.dispose()
  })

  it("redirects an already authenticated login page back to the landing page", async () => {
    const dom = mountMiniDom()
    activeUnmount = dom.unmount
    const env = setupAuthRuntime({ initialHref: "/?route=login" })
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService

    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({ schoolId: "demo", credential: "valid-ticket", username: "user" })
    await renderLoginPage(dom, env.runtime)

    await vi.waitFor(() => expect(router.current.getSnapshot().pageId).toBe("overview"))

    activeUnmount = undefined
    await dom.unmount()
    env.runtime.dispose()
  })

  it("keeps the login-success animation on the login route before redirecting", async () => {
    const dom = mountMiniDom()
    activeUnmount = dom.unmount
    const env = setupAuthRuntime({ initialHref: "/?route=login" })
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "good-pass")
    await submitLogin(dom)

    await vi.waitFor(() => {
      expect(session.getSnapshot().isAuthenticated).toBe(true)
      expect(dom.container.textContent).toContain("登录成功")
    })
    expect(router.current.getSnapshot().route).toBe("login")
    await vi.waitFor(() => expect(router.current.getSnapshot().pageId).toBe("overview"), {
      timeout: 2500,
    })

    activeUnmount = undefined
    await dom.unmount()
    env.runtime.dispose()
  })

  it("writes quick-relogin artifacts after setCredential clears them", async () => {
    const env = setupAuthRuntime({ initialHref: "/?route=settings" })
    const session = env.runtime.context.get("session")!
    const ui = env.runtime.context.get("ui")!
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))

    const loginPage = ui
      .getSnapshot()
      .pages.find((page) => page.pluginId === AUTH_UI_PLUGIN_ID && page.id === "login")!
    const login = loginPage.inject!() as LoginPageInject
    const rememberedPassword = "remembered-secret-1"
    const nextRememberedPassword = "remembered-secret-2"

    session.setArtifact(REMEMBERED_USERNAME_ARTIFACT, "stale-user", "demo")
    session.setArtifact(REMEMBERED_PASSWORD_ARTIFACT, "stale-secret", "demo")
    session.setArtifact("jwxtSession", "stale-session", "demo")

    login.setCredential(
      { schoolId: "demo", credential: "tgc-remembered", username: "20260001" },
      { username: "20260001", password: rememberedPassword }
    )
    let artifacts = session.getSnapshot().artifacts
    expect(artifacts[REMEMBERED_USERNAME_ARTIFACT]).toBe("20260001")
    expect(artifacts[REMEMBERED_PASSWORD_ARTIFACT]).toBe(rememberedPassword)
    expect(artifacts.jwxtSession).toBeUndefined()
    await vi.waitFor(() => {
      expect(
        [...env.secureBackend.map.values()].some((value) => value.includes(rememberedPassword))
      ).toBe(true)
    })

    login.setCredential(
      { schoolId: "demo", credential: "tgc-second-account", username: "20260002" },
      { username: "20260002", password: nextRememberedPassword }
    )
    artifacts = session.getSnapshot().artifacts
    expect(artifacts[REMEMBERED_USERNAME_ARTIFACT]).toBe("20260002")
    expect(artifacts[REMEMBERED_PASSWORD_ARTIFACT]).toBe(nextRememberedPassword)
    await vi.waitFor(() => {
      expect(
        [...env.secureBackend.map.values()].some((value) => value.includes(nextRememberedPassword))
      ).toBe(true)
      expect(
        [...env.secureBackend.map.values()].some((value) => value.includes(rememberedPassword))
      ).toBe(false)
    })

    login.setCredential(
      { schoolId: "demo", credential: "tgc-opted-out", username: "20260002" },
      null
    )
    artifacts = session.getSnapshot().artifacts
    expect(artifacts[REMEMBERED_USERNAME_ARTIFACT]).toBeUndefined()
    expect(artifacts[REMEMBERED_PASSWORD_ARTIFACT]).toBeUndefined()
    await vi.waitFor(() => {
      expect(
        [...env.secureBackend.map.values()].some((value) => value.includes(nextRememberedPassword))
      ).toBe(false)
    })

    login.setCredential(
      { schoolId: "demo", credential: "tgc-logout", username: "20260003" },
      { username: "20260003", password: nextRememberedPassword }
    )
    await vi.waitFor(() => {
      expect(
        [...env.secureBackend.map.values()].some((value) => value.includes(nextRememberedPassword))
      ).toBe(true)
    })

    slots.declare({ name: "settings.account", kind: "list" })
    const [accountEntry] = slots.select("settings.account")
    const account = accountEntry!.inject!() as AccountActionsInject
    await account.logout()

    artifacts = session.getSnapshot().artifacts
    expect(artifacts[REMEMBERED_USERNAME_ARTIFACT]).toBeUndefined()
    expect(artifacts[REMEMBERED_PASSWORD_ARTIFACT]).toBeUndefined()
    await vi.waitFor(() => {
      expect(
        [...env.secureBackend.map.values()].some((value) => value.includes(nextRememberedPassword))
      ).toBe(false)
    })
    env.runtime.dispose()
  })

  it.each([true, false])(
    "does not log out the replacement provider when quick relogin finishes after a hot switch (success=%s)",
    async (success) => {
      const started = Promise.withResolvers<void>()
      const gate = Promise.withResolvers<boolean>()
      const env = setupAuthRuntime({
        initialHref: "/?route=settings",
        relogin: () => {
          started.resolve()
          return gate.promise
        },
      })
      const slots = env.runtime.context.get("slots") as PluginSlotRegistry
      const session = env.runtime.context.get("session")!
      const providerRuntime = env.runtime.context.get("provider")!

      slots.declare({ name: "settings.account", kind: "list" })
      await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
      session.setCredential({
        schoolId: "demo",
        credential: "valid-tgc",
        username: "20260001",
      })
      const [entry] = slots.select("settings.account")
      const account = entry!.inject!() as AccountActionsInject

      const reloginPromise = account.relogin()
      await started.promise
      providerRuntime.selectSchool("other")
      await vi.waitFor(() => expect(providerRuntime.getSnapshot().provider?.id).toBe("other"))

      gate.resolve(success)
      await reloginPromise

      expect(env.logoutSpy).not.toHaveBeenCalled()
      expect(providerRuntime.getSnapshot().provider?.id).toBe("other")

      env.runtime.dispose()
    }
  )

  it("invalidates query and calls warmup when checkAuthStatus succeeds on provider/ready", async () => {
    const warmup = vi.fn(async () => {})
    const checkAuthStatus = vi.fn(async () => ({ authenticated: true }))
    const env = setupAuthRuntime({ checkAuthStatus, warmup })

    const session = env.runtime.context.get("session")!
    const onInvalidate = vi.fn()
    env.runtime.context.on("query/invalidate", onInvalidate)

    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({
      schoolId: "demo",
      credential: "valid-tgc",
      username: "20260001",
    })

    await vi.waitFor(() => {
      expect(checkAuthStatus).toHaveBeenCalledTimes(1)
      expect(warmup).toHaveBeenCalledTimes(1)
    })
    expect(onInvalidate).toHaveBeenCalled()
    expect(session.getSnapshot().isAuthenticated).toBe(true)
    expect(session.getSnapshot().sessionExpired).toBe(false)
    env.runtime.dispose()
  })

  it("retries checkAuthStatus in a native host and marks sessionExpired WITHOUT logging out or redirecting when expired", async () => {
    registerAuthBridge(true)
    const checkAuthStatus = vi.fn(async () => ({ authenticated: false }))
    const env = setupAuthRuntime({
      initialHref: "/?route=settings",
      checkAuthStatus,
      reloginResult: false,
    })

    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))

    session.setCredential({
      schoolId: "demo",
      credential: "stale-tgc",
      username: "20260001",
    })
    router.replace({ route: "overview" })

    await vi.waitFor(() => {
      expect(checkAuthStatus).toHaveBeenCalledTimes(2)
      expect(session.getSnapshot().sessionExpired).toBe(true)
    })

    // CRITICAL: isAuthenticated stays true, logout is NOT called, route stays on overview!
    expect(session.getSnapshot().isAuthenticated).toBe(true)
    expect(env.logoutSpy).not.toHaveBeenCalled()
    expect(router.current.getSnapshot().route).toBe("overview")

    env.runtime.dispose()
  })

  it("marks sessionExpired on AUTH_SESSION_EXPIRED error from checkAuthStatus while ignoring transient network errors", async () => {
    const envExpired = setupAuthRuntime({
      initialHref: "/?route=settings",
      reloginResult: false,
      checkAuthStatus: async () => {
        throw new ProviderError(
          ProviderErrorCode.AUTH_SESSION_EXPIRED,
          "CAS expired",
          undefined,
          401
        )
      },
    })
    const session1 = envExpired.runtime.context.get("session")!
    await vi.waitFor(() => expect(session1.getSnapshot().hasHydrated).toBe(true))
    session1.setCredential({ schoolId: "demo", credential: "tgc-1", username: "20260001" })

    await vi.waitFor(() => {
      expect(session1.getSnapshot().sessionExpired).toBe(true)
    })
    expect(session1.getSnapshot().isAuthenticated).toBe(true)
    expect(envExpired.logoutSpy).not.toHaveBeenCalled()
    envExpired.runtime.dispose()

    const checkNetworkErr = vi.fn(async (): Promise<AuthStatus> => {
      throw new ProviderError(ProviderErrorCode.NETWORK_ERROR, "offline")
    })
    const envOffline = setupAuthRuntime({
      initialHref: "/?route=settings",
      checkAuthStatus: checkNetworkErr,
    })
    const session2 = envOffline.runtime.context.get("session")!
    await vi.waitFor(() => expect(session2.getSnapshot().hasHydrated).toBe(true))
    session2.setCredential({ schoolId: "demo", credential: "tgc-2", username: "20260001" })

    await vi.waitFor(() => {
      expect(checkNetworkErr).toHaveBeenCalledTimes(1)
    })
    expect(session2.getSnapshot().isAuthenticated).toBe(true)
    expect(session2.getSnapshot().sessionExpired).toBe(false)
    envOffline.runtime.dispose()
  })

  it("marks sessionExpired for a structurally identical ProviderError copy from a ZIP bundle", async () => {
    class BundledProviderError extends Error {
      readonly code: string
      readonly status?: number

      constructor(code: string, message: string, status?: number) {
        super(message)
        this.name = "ProviderError"
        this.code = code
        this.status = status
      }
    }

    const foreignError = new BundledProviderError("AUTH_SESSION_EXPIRED", "bundled CAS expired")
    expect(foreignError).not.toBeInstanceOf(ProviderError)

    const env = setupAuthRuntime({
      initialHref: "/?route=settings",
      reloginResult: false,
      checkAuthStatus: async () => {
        throw foreignError
      },
    })
    const session = env.runtime.context.get("session")!
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({ schoolId: "demo", credential: "tgc-foreign", username: "20260001" })

    await vi.waitFor(() => {
      expect(session.getSnapshot().sessionExpired).toBe(true)
    })
    expect(session.getSnapshot().isAuthenticated).toBe(true)
    expect(env.logoutSpy).not.toHaveBeenCalled()
    env.runtime.dispose()
  })

  it.for(["profile.accountActions", "settings.account"] as const)(
    "renders %s as direct rows in the host card for guests and authenticated users",
    async (slot, { onTestFinished }) => {
      const dom = mountMiniDom()
      const { runtime } = setupAuthRuntime({ initialHref: "/?route=settings" })
      onTestFinished(() => runtime.dispose())
      onTestFinished(dom.unmount)
      const slots = runtime.context.get("slots") as PluginSlotRegistry
      const i18n = runtime.context.get("i18n") as PluginI18nRegistryService
      const session = runtime.context.get("session")!
      slots.declare({ name: slot, kind: "list" })
      await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))

      const [entry] = slots.select(slot)
      expect(entry).toBeDefined()
      await dom.render(
        <Card className="py-0">
          <CardContent className="flex flex-col divide-y divide-border py-1">
            <ContributionOutlet entry={entry!} slots={slots} i18n={i18n} />
          </CardContent>
        </Card>
      )

      function expectAccountRows(labels: string[]) {
        const card = dom.container.firstChild!
        const content = card.firstChild!
        expect(card.attributes.get("data-slot")).toBe("card")
        expect(content.attributes.get("data-slot")).toBe("card-content")
        const rows = content.childNodes.filter((node) => node.nodeType === 1)
        expect(rows.map((row) => [row.tagName, row.textContent])).toEqual(
          labels.map((label) => ["BUTTON", label])
        )
      }

      expectAccountRows(["去登录"])

      await act(async () => {
        session.setCredential({ schoolId: "demo", credential: "valid-tgc", username: "20260001" })
      })

      expectAccountRows(["重新登录", "退出登录"])
    }
  )

  it("renders shell.banner, shell.activity, profile.header, and login page as pure derived-props components", async () => {
    const dom = mountMiniDom()
    activeUnmount = dom.unmount

    const env = setupAuthRuntime({ initialHref: "/?route=settings" })
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const ui = env.runtime.context.get("ui")!
    const i18n = env.runtime.context.get("i18n") as PluginI18nRegistryService
    const session = env.runtime.context.get("session")!

    slots.declare({ name: "shell.banner", kind: "list" })
    slots.declare({ name: "shell.activity", kind: "list" })
    slots.declare({ name: "profile.header", kind: "single" })

    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))

    // Login page renders cleanly
    const loginPage = ui
      .getSnapshot()
      .pages.find((p) => p.pluginId === AUTH_UI_PLUGIN_ID && p.id === "login")!
    expect(loginPage.requiresProvider).toBe(false)
    const loginHtml = renderToStaticMarkup(
      <ContributionOutlet entry={loginPage} slots={slots} i18n={i18n} />
    )
    expect(loginHtml).toContain("酸橙盒")
    expect(loginHtml).not.toContain("切换学校")
    expect(loginHtml).toContain("记住密码")
    expect(loginHtml).toContain("orahako-login-password")
    expect(loginHtml).toContain("请输入账号")
    expect(loginHtml).not.toContain("使用校园统一身份认证账号登录")
    expect(loginHtml).not.toContain('role="tablist"')
    expect(loginHtml).toContain(`type="${"pass"}word"`)
    expect(loginHtml).toContain(`autoComplete="current-${"pass"}word"`)

    // Authenticate and mark sessionExpired -> banner & student profile render reactively
    session.setCredential({
      schoolId: "demo",
      credential: "valid-tgc",
      username: "20260001",
    })
    await vi.waitFor(() => {
      expect(env.runtime.context.get("provider")?.getSnapshot().status).toBe("ready")
    })
    session.setSessionExpired(true)

    const bannerEntry = slots.select("shell.banner")[0]!
    const headerEntry = slots.select("profile.header")[0]!

    await dom.render(
      <TooltipProvider>
        <div>
          <ContributionOutlet entry={bannerEntry} slots={slots} i18n={i18n} />
          <ContributionOutlet entry={headerEntry} slots={slots} i18n={i18n} />
        </div>
      </TooltipProvider>
    )

    await vi.waitFor(() => {
      expect(dom.container.textContent).toContain("登录已过期，请重新登录")
      expect(dom.container.textContent).toContain("李青橙")
      expect(dom.container.textContent).toContain("20260001")
    })
    activeUnmount = undefined
    await dom.unmount()
    env.runtime.dispose()
  })

  it("switches between Web and contributed login methods and completes through the shared session path", async () => {
    const dom = mountMiniDom()
    activeUnmount = dom.unmount

    const env = setupAuthRuntime({ initialHref: "/?route=login" })
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const ui = env.runtime.context.get("ui")!
    const i18n = env.runtime.context.get("i18n") as PluginI18nRegistryService
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService

    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setArtifact(REMEMBERED_PASSWORD_ARTIFACT, "web-password", "demo")

    const disposeMethod = slots.register(
      { id: "cpdaily", slot: "auth.login.methods", key: "cpdaily" },
      (props) => {
        if (props.schoolId !== "demo") return null
        if (props.view === "tab") {
          return (
            <button
              type="button"
              role="tab"
              id={props.tabId}
              aria-controls={props.panelId}
              aria-selected={props.active}
              disabled={props.disabled}
              onClick={props.select}
            >
              cpdaily(实验性)
            </button>
          )
        }
        return (
          <button
            type="button"
            onClick={() => {
              props.setBusy(true)
              props.complete(
                {
                  schoolId: "demo",
                  credential: "cpdaily-cas-credential",
                  username: "20260001",
                },
                { cpdailySession: "session-artifact" }
              )
            }}
          >
            cpdaily Panel
          </button>
        )
      }
    )

    const loginPage = ui
      .getSnapshot()
      .pages.find((page) => page.pluginId === AUTH_UI_PLUGIN_ID && page.id === "login")!
    await dom.render(<ContributionOutlet entry={loginPage} slots={slots} i18n={i18n} />)

    const webTab = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-method-tab-web"
    )[0]!
    const cpdailyTab = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-method-tab-cpdaily"
    )[0]!
    expect(getReactProps(webTab)["aria-selected"]).toBe(true)
    expect(getReactProps(cpdailyTab)["aria-selected"]).toBe(false)

    await act(async () => {
      ;(getReactProps(cpdailyTab).onClick as () => void)()
    })
    expect(dom.container.textContent).toContain("cpdaily Panel")
    expect(
      findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-username")
    ).toHaveLength(0)

    await act(async () => {
      ;(getReactProps(webTab).onClick as () => void)()
    })
    expect(
      findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-username")
    ).toHaveLength(1)

    await act(async () => {
      ;(getReactProps(cpdailyTab).onClick as () => void)()
    })
    const completeButton = findNodes(
      dom.container,
      (node) => node.tagName === "BUTTON" && node.textContent === "cpdaily Panel"
    )[0]!
    await act(async () => {
      ;(getReactProps(completeButton).onClick as () => void)()
    })

    expect(session.getSnapshot().credential).toBe("cpdaily-cas-credential")
    expect(session.getSnapshot().username).toBe("20260001")
    expect(session.getArtifact(REMEMBERED_PASSWORD_ARTIFACT, "demo")).toBeNull()
    expect(session.getArtifact("cpdailySession", "demo")).toBe("session-artifact")
    expect(dom.container.textContent).toContain("登录成功")
    await vi.waitFor(() => expect(router.current.getSnapshot().pageId).toBe("overview"), {
      timeout: 2500,
    })

    disposeMethod()
    activeUnmount = undefined
    await dom.unmount()
    env.runtime.dispose()
  })

  it("transitions LoginPage inline into step 2 MFA verification and completes login without a modal", async () => {
    const dom = mountMiniDom()
    activeUnmount = dom.unmount

    const env = setupAuthRuntime({ initialHref: "/?route=login" })
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const ui = env.runtime.context.get("ui")!
    const i18n = env.runtime.context.get("i18n") as PluginI18nRegistryService
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService

    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))

    const loginPage = ui
      .getSnapshot()
      .pages.find((p) => p.pluginId === AUTH_UI_PLUGIN_ID && p.id === "login")!
    await dom.render(<ContributionOutlet entry={loginPage} slots={slots} i18n={i18n} />)

    const usernameInput = findNodes(
      dom.container,
      (n) => getReactProps(n).id === "orahako-login-username"
    )[0]!
    const passwordInput = findNodes(
      dom.container,
      (n) => getReactProps(n).id === "orahako-login-password"
    )[0]!
    const credentialsForm = findNodes(dom.container, (n) => n.tagName === "FORM")[0]!

    await act(async () => {
      const onUserChange = getReactProps(usernameInput).onChange as
        ((e: { target: { value: string } }) => void) | undefined
      const onPassChange = getReactProps(passwordInput).onChange as
        ((e: { target: { value: string } }) => void) | undefined
      onUserChange?.({ target: { value: "20260001" } })
      onPassChange?.({ target: { value: "mfa-pass" } })
    })

    await act(async () => {
      const onSubmit = getReactProps(credentialsForm).onSubmit as
        ((e: { preventDefault(): void }) => void) | undefined
      onSubmit?.({ preventDefault() {} })
    })

    await vi.waitFor(() => {
      expect(dom.container.textContent).toContain("二次验证")
    })

    // Back button returns to step 1 while preserving credentials
    const backBtn = findNodes(
      dom.container,
      (n) => n.tagName === "BUTTON" && n.textContent.includes("返回修改账号")
    )[0]!
    await act(async () => {
      const onClick = getReactProps(backBtn).onClick as (() => void) | undefined
      onClick?.()
    })
    expect(dom.container.textContent).toContain("登录账号")

    // Re-enter MFA step immediately; ui-auth no longer applies a local login rate limit.
    const formAgain = findNodes(dom.container, (n) => n.tagName === "FORM")[0]!
    await act(async () => {
      const onSubmit = getReactProps(formAgain).onSubmit as
        ((e: { preventDefault(): void }) => void) | undefined
      onSubmit?.({ preventDefault() {} })
    })
    await vi.waitFor(() => {
      expect(dom.container.textContent).toContain("二次验证")
    })

    // Request MFA code inline
    const requestBtn = findNodes(
      dom.container,
      (n) => n.tagName === "BUTTON" && n.textContent.includes("获取验证码")
    )[0]!
    await act(async () => {
      const onClick = getReactProps(requestBtn).onClick as (() => void) | undefined
      onClick?.()
    })
    await vi.waitFor(() => {
      expect(dom.container.textContent).toContain("138****0000")
    })

    // Enter verification code and submit
    const codeInput = findNodes(
      dom.container,
      (n) => getReactProps(n).id === "orahako-login-mfa-code"
    )[0]!
    const mfaForm = findNodes(dom.container, (n) => n.tagName === "FORM")[0]!

    await act(async () => {
      const onChange = getReactProps(codeInput).onChange as
        ((e: { target: { value: string } }) => void) | undefined
      onChange?.({ target: { value: "654321" } })
    })

    await act(async () => {
      const onSubmit = getReactProps(mfaForm).onSubmit as
        ((e: { preventDefault(): void }) => void) | undefined
      onSubmit?.({ preventDefault() {} })
    })

    await vi.waitFor(() => {
      expect(session.getSnapshot().isAuthenticated).toBe(true)
      expect(session.getSnapshot().credential).toBe("mfa-ticket")
      expect(dom.container.textContent).toContain("登录成功")
    })

    await vi.waitFor(
      () => {
        expect(router.current.getSnapshot().pageId).toBe("overview")
      },
      { timeout: 2500 }
    )

    activeUnmount = undefined
    await dom.unmount()
    env.runtime.dispose()
  })

  it("renders dynamic server-provided mfaMethods on frame 1 without calling discoverMfaMethods and supports OTP", async () => {
    const dom = mountMiniDom()
    activeUnmount = dom.unmount

    const discoverSpy = vi.fn(async () => [])
    const submitSpy = vi.fn(async () => "otp-ticket")
    const env = setupAuthRuntime({ initialHref: "/?route=login" })
    const providerRuntime = env.runtime.context.get("provider")!
    const activeProvider = providerRuntime.getActive()
    const baseAuth = activeProvider.slices.auth!
    activeProvider.slices.auth = {
      ...baseAuth,
      loginStep1: async (input) => ({
        authenticated: false,
        needsMfa: true,
        username: input.username,
        mfaMethods: [
          {
            id: "10",
            kind: "code",
            label: "动态口令",
            requiresSend: false,
            defaultSelected: true,
          },
          {
            id: "3",
            kind: "code",
            label: "短信",
            requiresSend: true,
            cooldownSeconds: 120,
          },
        ],
      }),
      discoverMfaMethods: discoverSpy,
      submitMfaCode: submitSpy,
    }

    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const ui = env.runtime.context.get("ui")!
    const i18n = env.runtime.context.get("i18n") as PluginI18nRegistryService
    const session = env.runtime.context.get("session")!

    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))

    const loginPage = ui
      .getSnapshot()
      .pages.find((p) => p.pluginId === AUTH_UI_PLUGIN_ID && p.id === "login")!
    await dom.render(<ContributionOutlet entry={loginPage} slots={slots} i18n={i18n} />)

    const usernameInput = findNodes(
      dom.container,
      (n) => getReactProps(n).id === "orahako-login-username"
    )[0]!
    const passwordInput = findNodes(
      dom.container,
      (n) => getReactProps(n).id === "orahako-login-password"
    )[0]!
    const credentialsForm = findNodes(dom.container, (n) => n.tagName === "FORM")[0]!

    await act(async () => {
      ;(getReactProps(usernameInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: "20260001" },
      })
      ;(getReactProps(passwordInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: "any-pass" },
      })
    })
    await act(async () => {
      ;(getReactProps(credentialsForm).onSubmit as (e: { preventDefault(): void }) => void)({
        preventDefault() {},
      })
    })

    await vi.waitFor(() => {
      expect(dom.container.textContent).toContain("动态口令")
      expect(dom.container.textContent).toContain("短信")
    })
    expect(discoverSpy).not.toHaveBeenCalled()
    // OTP (requiresSend: false) renders no send-code button.
    expect(dom.container.textContent).not.toContain("获取验证码")

    const codeInput = findNodes(
      dom.container,
      (n) => getReactProps(n).id === "orahako-login-mfa-code"
    )[0]!
    const mfaForm = findNodes(dom.container, (n) => n.tagName === "FORM")[0]!
    await act(async () => {
      ;(getReactProps(codeInput).onChange as (e: { target: { value: string } }) => void)({
        target: { value: "123456" },
      })
    })
    await act(async () => {
      ;(getReactProps(mfaForm).onSubmit as (e: { preventDefault(): void }) => void)({
        preventDefault() {},
      })
    })

    await vi.waitFor(() => {
      expect(session.getSnapshot().credential).toBe("otp-ticket")
    })
    expect(submitSpy).toHaveBeenCalledWith({
      challenge: {
        method: "10",
        methodCode: "10",
        mobileHint: "",
        username: "20260001",
      },
      code: "123456",
    })

    activeUnmount = undefined
    await dom.unmount()
    env.runtime.dispose()
  })
})

describe("provider-declared login UI, captcha lifecycle, and rate limiting", () => {
  it("eagerly shows loading and failure states, then retries without a username via refreshCaptcha", async ({
    onTestFinished,
  }) => {
    const prepared = Promise.withResolvers<void>()
    const prepareLogin = vi.fn(() => prepared.promise)
    const resetLoginSession = vi.fn(async () => {})
    const getCaptchaUrl = vi.fn(async () => {
      throw new Error("captcha unavailable")
    })
    const refreshCaptcha = vi.fn(async () => "data:image/png;base64,REFRESHED")
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: {
        captchaMode: "always",
        prepareLogin,
        resetLoginSession,
        getCaptchaUrl,
        refreshCaptcha,
      },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    expect(dom.container.textContent).toContain("验证码加载中...")
    expect(
      findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-captcha")
    ).toHaveLength(1)
    await vi.waitFor(() => expect(prepareLogin).toHaveBeenCalledOnce())

    await act(async () => {
      prepared.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(dom.container.textContent).toContain("验证码加载失败"))

    const retry = findNodes(
      dom.container,
      (node) => node.tagName === "BUTTON" && node.textContent.includes("点击重试")
    )[0]!
    expect(
      getReactProps(
        findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-username")[0]!
      ).value
    ).toBe("")
    await act(async () => {
      ;(getReactProps(retry).onClick as () => void)()
    })

    await vi.waitFor(() => {
      expect(refreshCaptcha).toHaveBeenCalledOnce()
      expect(
        findNodes(
          dom.container,
          (node) => getReactProps(node).src === "data:image/png;base64,REFRESHED"
        )
      ).toHaveLength(1)
    })
    expect(prepareLogin).toHaveBeenCalledOnce()
    expect(resetLoginSession).toHaveBeenCalledOnce()
  })

  it("submits autofilled credentials against the eagerly prepared session and renders loginUi", async ({
    onTestFinished,
  }) => {
    const prepareLogin = vi.fn(async () => {})
    const resetLoginSession = vi.fn(async () => {})
    const loginStep1 = vi.fn(async (input: { username: string; captcha?: string }) => ({
      authenticated: true,
      needsMfa: false,
      username: input.username,
      credential: "eager-ticket",
    }))
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: {
        captchaMode: "always",
        prepareLogin,
        resetLoginSession,
        getCaptchaUrl: async () => "data:image/png;base64,EAGER",
        loginStep1,
        loginUi: {
          subtitle: "使用学校账号登录",
          usernameLabel: "工号",
          usernamePlaceholder: "请输入工号",
          passwordLabel: "统一密码",
          passwordPlaceholder: "请输入统一密码",
        },
      },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await vi.waitFor(() =>
      expect(
        findNodes(
          dom.container,
          (node) => getReactProps(node).src === "data:image/png;base64,EAGER"
        )
      ).toHaveLength(1)
    )
    expect(dom.container.textContent).toContain("使用学校账号登录")
    expect(dom.container.textContent).toContain("工号")
    expect(dom.container.textContent).toContain("统一密码")
    const usernameInput = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-username"
    )[0]!
    const passwordInput = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-password"
    )[0]!
    expect(getReactProps(usernameInput).placeholder).toBe("请输入工号")
    expect(getReactProps(passwordInput).placeholder).toBe("请输入统一密码")

    await fillLoginCredentials(dom, "auto-user", "auto-pass")
    const captchaInput = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-captcha"
    )[0]!
    await act(async () => {
      ;(getReactProps(captchaInput).onChange as (event: { target: { value: string } }) => void)({
        target: { value: "1234" },
      })
    })
    await submitLogin(dom)

    await vi.waitFor(() => expect(loginStep1).toHaveBeenCalledOnce())
    expect(loginStep1).toHaveBeenCalledWith({
      username: "auto-user",
      password: "auto-pass",
      captcha: "1234",
      skipRateLimit: false,
    })
    expect(resetLoginSession).toHaveBeenCalledOnce()
    expect(prepareLogin).toHaveBeenCalledOnce()
    expect(env.runtime.context.get("session")!.getSnapshot().credential).toBe("eager-ticket")
  })

  it("preserves blob captchas and adds cache busters with the correct URL separator", async ({
    onTestFinished,
  }) => {
    const refreshCaptcha = vi
      .fn()
      .mockResolvedValueOnce("https://example.test/captcha")
      .mockResolvedValueOnce("blob:orahako-captcha")
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: {
        captchaMode: "always",
        getCaptchaUrl: async () => "https://example.test/captcha?session=abc",
        refreshCaptcha,
      },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await vi.waitFor(() => {
      const image = findNodes(dom.container, (node) => node.tagName === "IMG")[0]!
      expect(String(getReactProps(image).src)).toMatch(
        /^https:\/\/example\.test\/captcha\?session=abc&_=\d+$/
      )
    })

    let refresh = findNodes(
      dom.container,
      (node) => node.tagName === "BUTTON" && getReactProps(node)["aria-label"] === "点击刷新验证码"
    )[0]!
    await act(async () => {
      ;(getReactProps(refresh).onClick as () => void)()
    })
    await vi.waitFor(() => {
      const image = findNodes(dom.container, (node) => node.tagName === "IMG")[0]!
      expect(String(getReactProps(image).src)).toMatch(/^https:\/\/example\.test\/captcha\?_=\d+$/)
    })

    refresh = findNodes(
      dom.container,
      (node) => node.tagName === "BUTTON" && getReactProps(node)["aria-label"] === "点击刷新验证码"
    )[0]!
    await act(async () => {
      ;(getReactProps(refresh).onClick as () => void)()
    })
    await vi.waitFor(() => {
      const image = findNodes(dom.container, (node) => node.tagName === "IMG")[0]!
      expect(getReactProps(image).src).toBe("blob:orahako-captcha")
    })
  })

  it("does not let a stale eager captcha request overwrite a school change", async ({
    onTestFinished,
  }) => {
    const pendingCaptcha = Promise.withResolvers<string>()
    const getCaptchaUrl = vi.fn(() => pendingCaptcha.promise)
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: { captchaMode: "always", getCaptchaUrl },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await vi.waitFor(() => expect(getCaptchaUrl).toHaveBeenCalledOnce())
    const provider = env.runtime.context.get("provider")!
    await act(async () => {
      provider.selectSchool("other")
    })
    await vi.waitFor(() => expect(provider.getSnapshot().schoolId).toBe("other"))
    await act(async () => {
      pendingCaptcha.resolve("data:image/png;base64,STALE")
      await Promise.resolve()
    })

    expect(
      findNodes(dom.container, (node) => getReactProps(node).src === "data:image/png;base64,STALE")
    ).toHaveLength(0)
    expect(
      findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-captcha")
    ).toHaveLength(0)
  })

  it("skips username blur probes entirely when captchaMode is none", async ({ onTestFinished }) => {
    const prepareLogin = vi.fn(async () => {})
    const resetLoginSession = vi.fn(async () => {})
    const checkCaptchaNeeded = vi.fn(async () => true)
    const getCaptchaUrl = vi.fn(async () => "data:image/png;base64,UNUSED")
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: {
        captchaMode: "none",
        prepareLogin,
        resetLoginSession,
        checkCaptchaNeeded,
        getCaptchaUrl,
      },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "pass")
    const usernameInput = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-username"
    )[0]!
    await act(async () => {
      ;(getReactProps(usernameInput).onBlur as () => void)()
    })

    expect(checkCaptchaNeeded).not.toHaveBeenCalled()
    expect(getCaptchaUrl).not.toHaveBeenCalled()
    expect(prepareLogin).not.toHaveBeenCalled()
    expect(resetLoginSession).not.toHaveBeenCalled()
    expect(
      findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-captcha")
    ).toHaveLength(0)
  })

  it("refreshes a single-use captcha and clears its input after a non-captcha login failure", async ({
    onTestFinished,
  }) => {
    const refreshCaptcha = vi.fn(async () => "data:image/png;base64,NEXT")
    const loginStep1 = vi.fn(async () => {
      throw new ProviderError(ProviderErrorCode.AUTH_INVALID_CREDENTIAL, "账号或密码错误")
    })
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: {
        captchaMode: "always",
        getCaptchaUrl: async () => "data:image/png;base64,FIRST",
        refreshCaptcha,
        loginStep1,
      },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await vi.waitFor(() =>
      expect(
        findNodes(
          dom.container,
          (node) => getReactProps(node).src === "data:image/png;base64,FIRST"
        )
      ).toHaveLength(1)
    )
    await fillLoginCredentials(dom, "user", "wrong-pass")
    const captchaInput = findNodes(
      dom.container,
      (node) => getReactProps(node).id === "orahako-login-captcha"
    )[0]!
    await act(async () => {
      ;(getReactProps(captchaInput).onChange as (event: { target: { value: string } }) => void)({
        target: { value: "old-captcha" },
      })
    })
    await submitLogin(dom)

    await vi.waitFor(() => {
      expect(refreshCaptcha).toHaveBeenCalledOnce()
      const currentCaptchaInput = findNodes(
        dom.container,
        (node) => getReactProps(node).id === "orahako-login-captcha"
      )[0]!
      expect(getReactProps(currentCaptchaInput).value).toBe("")
      expect(
        findNodes(dom.container, (node) => getReactProps(node).src === "data:image/png;base64,NEXT")
      ).toHaveLength(1)
    })
    expect(toastMocks.error).toHaveBeenCalledWith("账号或密码错误")
  })

  it("shows the provider captcha error and refreshes through prepareLogin plus async getCaptchaUrl", async ({
    onTestFinished,
  }) => {
    const prepareLogin = vi.fn(async () => {})
    const loginStep1 = vi.fn(async () => {
      throw new ProviderError(ProviderErrorCode.AUTH_CAPTCHA_REQUIRED, "验证码错误")
    })
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=login",
      auth: { prepareLogin, loginStep1, getCaptchaUrl: async () => "data:image/png;base64,ASYNC" },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "pass")
    await submitLogin(dom)

    await vi.waitFor(() => {
      expect(toastMocks.error).toHaveBeenCalledWith("验证码错误")
      expect(
        findNodes(
          dom.container,
          (node) => getReactProps(node).src === "data:image/png;base64,ASYNC"
        )
      ).toHaveLength(1)
    })
    expect(prepareLogin).toHaveBeenCalledTimes(2)
    expect(
      getReactProps(
        findNodes(dom.container, (node) => getReactProps(node).id === "orahako-login-captcha")[0]!
      ).value
    ).toBe("")
  })

  it("uses provider RATE_LIMITED details for countdown and the login-anyway action", async ({
    onTestFinished,
  }) => {
    const loginStep1 = vi
      .fn()
      .mockRejectedValueOnce(
        new ProviderError(ProviderErrorCode.RATE_LIMITED, "provider limited", undefined, 429, {
          retryAfterMs: 45_000,
          reason: "interval",
        })
      )
      .mockResolvedValue({
        authenticated: true,
        needsMfa: false,
        username: "user",
        credential: "skip-limit-ticket",
      })
    const dom = mountMiniDom()
    const env = setupAuthRuntime({ initialHref: "/?route=login", auth: { loginStep1 } })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "pass")
    await submitLogin(dom)
    await vi.waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    const call = toastMocks.error.mock.calls.find(([message]) =>
      String(message).includes("登录过于频繁")
    )!
    expect(call[0]).toBe("登录过于频繁，请 45 秒后再试")
    const options = call[1] as { action: { label: string; onClick: () => void } }
    expect(options.action.label).toBe("仍然登录")
    expect(dom.container.textContent).toContain("45 秒后可重试")

    await act(async () => {
      options.action.onClick()
    })
    await vi.waitFor(() =>
      expect(env.runtime.context.get("session")!.getSnapshot().credential).toBe("skip-limit-ticket")
    )
    expect(loginStep1).toHaveBeenCalledTimes(2)
    expect(loginStep1.mock.calls[1]![0]).toMatchObject({ skipRateLimit: true })
  })

  it("logs out and redirects only when quick relogin reports invalid credentials", async ({
    onTestFinished,
  }) => {
    const env = setupAuthRuntime({
      initialHref: "/?route=settings",
      relogin: async () => {
        throw new ProviderError(ProviderErrorCode.AUTH_INVALID_CREDENTIAL, "invalid credentials")
      },
    })
    onTestFinished(() => env.runtime.dispose())
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService
    slots.declare({ name: "settings.account", kind: "list" })
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({ schoolId: "demo", credential: "stale-ticket", username: "user" })
    await vi.waitFor(() =>
      expect(env.runtime.context.get("provider")!.getSnapshot().status).toBe("ready")
    )
    session.setSessionExpired(true)
    const account = slots.select("settings.account")[0]!.inject!() as AccountActionsInject

    await account.relogin()

    expect(env.logoutSpy).toHaveBeenCalledOnce()
    expect(router.current.getSnapshot().route).toBe("login")
  })

  it("preserves the session for MFA cancellation without showing an error toast", async ({
    onTestFinished,
  }) => {
    const env = setupAuthRuntime({ initialHref: "/?route=settings", reloginResult: false })
    onTestFinished(() => env.runtime.dispose())
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService
    slots.declare({ name: "settings.account", kind: "list" })
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({ schoolId: "demo", credential: "valid-ticket", username: "user" })
    await vi.waitFor(() =>
      expect(env.runtime.context.get("provider")!.getSnapshot().status).toBe("ready")
    )
    session.setSessionExpired(true)
    toastMocks.error.mockClear()
    const account = slots.select("settings.account")[0]!.inject!() as AccountActionsInject

    await account.relogin()

    expect(env.logoutSpy).not.toHaveBeenCalled()
    expect(router.current.getSnapshot().route).toBe("settings")
    expect(session.getSnapshot().credential).toBe("valid-ticket")
    expect(session.getSnapshot().sessionExpired).toBe(true)
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it("preserves the expired session when quick relogin times out", async ({ onTestFinished }) => {
    const env = setupAuthRuntime({
      initialHref: "/?route=settings",
      relogin: async () => {
        throw new Error("network timeout")
      },
    })
    onTestFinished(() => env.runtime.dispose())
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const session = env.runtime.context.get("session")!
    const router = env.runtime.context.get("router") as PluginRouterService
    slots.declare({ name: "settings.account", kind: "list" })
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({ schoolId: "demo", credential: "valid-ticket", username: "user" })
    await vi.waitFor(() =>
      expect(env.runtime.context.get("provider")!.getSnapshot().status).toBe("ready")
    )
    session.setSessionExpired(true)
    const account = slots.select("settings.account")[0]!.inject!() as AccountActionsInject

    await account.relogin()

    expect(env.logoutSpy).not.toHaveBeenCalled()
    expect(router.current.getSnapshot().route).toBe("settings")
    expect(session.getSnapshot().credential).toBe("valid-ticket")
    expect(session.getSnapshot().sessionExpired).toBe(true)
  })

  it("keeps the session intact when provider quick relogin is rate limited", async ({
    onTestFinished,
  }) => {
    const env = setupAuthRuntime({
      initialHref: "/?route=settings",
      relogin: async () => {
        throw new ProviderError(
          ProviderErrorCode.RATE_LIMITED,
          "provider limited",
          undefined,
          429,
          { retryAfterMs: 45_000, reason: "interval" }
        )
      },
    })
    onTestFinished(() => env.runtime.dispose())
    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const session = env.runtime.context.get("session")!
    slots.declare({ name: "settings.account", kind: "list" })
    await vi.waitFor(() => expect(session.getSnapshot().hasHydrated).toBe(true))
    session.setCredential({ schoolId: "demo", credential: "valid-ticket", username: "user" })
    await vi.waitFor(() =>
      expect(env.runtime.context.get("provider")!.getSnapshot().status).toBe("ready")
    )
    const account = slots.select("settings.account")[0]!.inject!() as AccountActionsInject

    await account.relogin()

    expect(toastMocks.error).toHaveBeenCalledWith("登录过于频繁，请 45 秒后再试")
    expect(env.logoutSpy).not.toHaveBeenCalled()
    expect(session.getSnapshot().credential).toBe("valid-ticket")
    expect(session.getSnapshot().sessionExpired).toBe(true)
  })

  it("does not locally block repeated logins for providers without rate limiting", async ({
    onTestFinished,
  }) => {
    const loginStep1 = vi.fn(async (input: { username: string }) => ({
      authenticated: false,
      needsMfa: false,
      username: input.username,
    }))
    const dom = mountMiniDom()
    const env = setupAuthRuntime({ initialHref: "/?route=login", auth: { loginStep1 } })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "pass")
    await submitLogin(dom)
    await vi.waitFor(() => expect(loginStep1).toHaveBeenCalledOnce())
    await submitLogin(dom)
    await vi.waitFor(() => expect(loginStep1).toHaveBeenCalledTimes(2))
    expect(loginStep1.mock.calls[1]![0]).toMatchObject({ skipRateLimit: false })
    expect(dom.container.textContent).not.toContain("秒后可重试")
  })

  it("shows server message directly for upstream RATE_LIMITED without retryAfterMs", async ({
    onTestFinished,
  }) => {
    const loginStep1 = vi
      .fn()
      .mockRejectedValue(
        new ProviderError(
          ProviderErrorCode.RATE_LIMITED,
          "IP 被认证网关冻结,请稍后再试或联系管理员",
          undefined,
          429
        )
      )
    const dom = mountMiniDom()
    const env = setupAuthRuntime({ initialHref: "/?route=login", auth: { loginStep1 } })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "pass")
    await submitLogin(dom)
    await vi.waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("IP 被认证网关冻结,请稍后再试或联系管理员")
    )
    expect(dom.container.textContent).not.toContain("秒后可重试")
  })

  it("shows a friendly protocol mismatch notice without locking submit on BACKEND_PROTOCOL_ERROR", async ({
    onTestFinished,
  }) => {
    const loginStep1 = vi
      .fn()
      .mockRejectedValue(
        new ProviderError(
          ProviderErrorCode.BACKEND_PROTOCOL_ERROR,
          "login page missing 'execution' field",
          undefined,
          500
        )
      )
    const dom = mountMiniDom()
    const env = setupAuthRuntime({ initialHref: "/?route=login", auth: { loginStep1 } })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    await renderLoginPage(dom, env.runtime)
    await fillLoginCredentials(dom, "user", "pass")
    await submitLogin(dom)
    await vi.waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    const message = String(toastMocks.error.mock.calls[0]?.[0] ?? "")
    expect(message).toContain("未识别的异常")
    expect(message).toContain("检查更新")
    expect(dom.container.textContent).not.toContain("秒后可重试")
  })

  it("suppresses SessionExpiredBanner while the initial startup auth check is still pending", async ({
    onTestFinished,
  }) => {
    const authCheckGate = Promise.withResolvers<{ authenticated: boolean }>()
    const dom = mountMiniDom()
    const env = setupAuthRuntime({
      initialHref: "/?route=overview",
      auth: {
        checkAuthStatus: vi.fn(() => authCheckGate.promise),
      },
    })
    onTestFinished(() => env.runtime.dispose())
    onTestFinished(dom.unmount)

    const slots = env.runtime.context.get("slots") as PluginSlotRegistry
    const i18n = env.runtime.context.get("i18n") as PluginI18nRegistryService
    const session = env.runtime.context.get("session")!
    slots.declare({ name: "shell.banner", kind: "list" })

    session.setCredential({
      schoolId: "demo",
      credential: "valid-tgc",
      username: "20260001",
    })
    await vi.waitFor(() =>
      expect(env.runtime.context.get("provider")?.getSnapshot().status).toBe("ready")
    )
    // Simulate a transient expired flag while startup checkAuthStatus() is still in flight.
    session.setSessionExpired(true)

    const bannerEntry = slots.select("shell.banner")[0]!
    await dom.render(<ContributionOutlet entry={bannerEntry} slots={slots} i18n={i18n} />)
    expect(dom.container.textContent).not.toContain("登录已过期，请重新登录")

    // Once startup check confirms the session is valid, banner stays hidden.
    await act(async () => {
      authCheckGate.resolve({ authenticated: true })
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(session.getSnapshot().sessionExpired).toBe(false))
    expect(dom.container.textContent).not.toContain("登录已过期，请重新登录")
  })
})
