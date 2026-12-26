import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PluginHost } from "@orahako/kernel"
import {
  createMemoryBlobStorage,
  defineDictionary,
  definePlugin,
  PLUGIN_API_VERSION,
  registerNativeHostBridge,
  validatePluginManifest,
  WEB_HOST_BRIDGE,
  type CompositionSource,
  type PluginNativeCapabilityService,
  type PluginNativeService,
} from "@orahako/sdk"
import { httpRuntimePlugin } from "@orahako/runtime-http"
import { i18nRegistryPlugin } from "@orahako/runtime-i18n"
import {
  attachDeepLinkListener,
  attachNativeWebViewLifecycle,
  NATIVE_WEBVIEW_CAPABILITY,
  nativeRuntimePlugin,
  parseDeepLink,
} from "@orahako/runtime-native"
import { navigationRuntimePlugin, PluginRouter, routerRuntimePlugin } from "@orahako/runtime-router"
import { settingsRegistryPlugin } from "@orahako/runtime-settings"
import { OrahakoApp, slotRegistryPlugin } from "@orahako/runtime-slots"
import { storageRuntimePlugin } from "@orahako/runtime-storage"
import { appearanceRuntimePlugin, uiRegistryPlugin } from "@orahako/runtime-ui"
import { themeDefaultPlugin } from "@orahako/theme-default"
import { useBackLayer } from "@orahako/ui-primitives"
import { PROFILE_PLUGIN_ID, uiProfilePlugin } from "@orahako/ui-profile"
import { SETTINGS_PLUGIN_ID, uiSettingsPlugin } from "@orahako/ui-settings"
import {
  appearanceStore,
  BackgroundMediaController,
  buildCardStyleCss,
  buildDynamicColorCss,
  buildSidebarGroups,
  computeCardBgOpacity,
  extractPaletteFromRgba,
  formatDynamicSwatchColor,
  manifest,
  OrahakoBrandMark,
  PAGE_TRANSITION_STYLE,
  parseHexToDynamicColorSeed,
  resolvePageOutletTransitionMode,
  SHELL_PLUGIN_ID,
  srgbToOklch,
  uiShellPlugin,
} from "../src"
import { oklchToHex } from "../src/dynamic-color"

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  readonly tagName?: string
  readonly namespaceURI = "http://www.w3.org/1999/xhtml"
  readonly childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniNode | null = null
  defaultView: unknown = undefined
  nodeValue?: string
  readonly styleProps = new Map<string, string>()
  readonly classes = new Set<string>()
  readonly style: Record<string, unknown>
  readonly classList: {
    add: (...tokens: string[]) => void
    remove: (...tokens: string[]) => void
    toggle: (token: string, force?: boolean) => boolean
    contains: (token: string) => boolean
  }
  readonly attributes = new Map<string, string>()
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>()
  private rawText = ""

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    if (nodeType === 1) this.tagName = nodeName
    this.style = {
      setProperty: (k: string, v: string) => {
        this.styleProps.set(k, v)
      },
      removeProperty: (k: string) => {
        this.styleProps.delete(k)
      },
      getPropertyValue: (k: string) => this.styleProps.get(k) ?? "",
    }
    this.classList = {
      add: (...tokens: string[]) => {
        for (const t of tokens) this.classes.add(t)
      },
      remove: (...tokens: string[]) => {
        for (const t of tokens) this.classes.delete(t)
      },
      toggle: (token: string, force?: boolean) => {
        const next = force ?? !this.classes.has(token)
        if (next) this.classes.add(token)
        else this.classes.delete(token)
        return next
      },
      contains: (token: string) => this.classes.has(token),
    }
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: MiniNode, before: MiniNode | null): MiniNode {
    if (!before) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    const idx = this.childNodes.indexOf(before)
    child.parentNode = this
    if (idx >= 0) this.childNodes.splice(idx, 0, child)
    else this.childNodes.push(child)
    return child
  }

  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(fn)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  getBoundingClientRect(): { width: number; height: number } {
    return { width: 288, height: 64 }
  }

  focus(): void {}

  closest(): null {
    return null
  }

  querySelector(): null {
    return null
  }

  querySelectorAll(): MiniNode[] {
    return []
  }

  findByAttr(attrName: string, attrValue?: string): MiniNode | undefined {
    if (
      this.attributes.has(attrName) &&
      (attrValue === undefined || this.attributes.get(attrName) === attrValue)
    ) {
      return this
    }
    for (const child of this.childNodes) {
      const found = child.findByAttr(attrName, attrValue)
      if (found) return found
    }
    return undefined
  }

  set textContent(val: string) {
    this.childNodes.length = 0
    this.rawText = String(val)
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ""
    if (this.nodeType === 8) return ""
    if (this.childNodes.length === 0) return this.rawText
    return this.childNodes.map((c) => c.textContent).join("")
  }

  toHtml(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ""
    if (this.nodeType === 8) return ""
    const inner =
      this.childNodes.length > 0 ? this.childNodes.map((c) => c.toHtml()).join("") : this.rawText
    if (this.nodeType !== 1) return inner
    const tag = this.nodeName.toLowerCase()
    const attrs = Array.from(this.attributes.entries())
      .map(([k, v]) => ` ${k}="${v}"`)
      .join("")
    return `<${tag}${attrs}>${inner}</${tag}>`
  }
}

function getReactProps<T extends Record<string, unknown>>(node: MiniNode | undefined): T {
  if (!node) throw new Error("Expected React node")
  const record = node as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith("__reactProps$") && typeof value === "object" && value !== null) {
      return value as T
    }
  }
  throw new Error("No React props found on node")
}

function changeReactInput(node: MiniNode | undefined, value: string): void {
  getReactProps<{
    onChange: (event: { target: { value: string } }) => void
  }>(node).onChange({ target: { value } })
}

function endReactSlider(node: MiniNode | undefined): void {
  getReactProps<{ onKeyDown: (event: { key: string; preventDefault: () => void }) => void }>(
    node
  ).onKeyDown({ key: "End", preventDefault() {} })
}

function mountShellDom() {
  const prevWin = globalThis.window
  const prevDoc = globalThis.document
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
  const prevForm = (globalThis as Record<string, unknown>).HTMLFormElement
  const prevInput = (globalThis as Record<string, unknown>).HTMLInputElement

  const doc = new MiniNode(9, "#document")
  const docElement = new MiniNode(1, "HTML")
  const body = new MiniNode(1, "BODY")
  doc.appendChild(docElement)
  docElement.appendChild(body)

  class FakeHTMLFormElement {}
  class FakeHTMLInputElement {
    private val = ""
    get value(): string {
      return this.val
    }
    set value(next: string) {
      this.val = next
    }
  }

  const fakeWin = {
    event: undefined,
    HTMLIFrameElement: class {},
    HTMLFormElement: FakeHTMLFormElement,
    HTMLInputElement: FakeHTMLInputElement,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    screen: { width: 1280, height: 800 },
    getComputedStyle: () => ({
      direction: "ltr",
      getPropertyValue: () => "",
    }),
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  doc.defaultView = fakeWin

  const docObj = Object.assign(doc, {
    documentElement: docElement,
    body,
    cookie: "",
    activeElement: null,
    querySelector: () => null,
    createElement(tag: string) {
      const el = new MiniNode(1, tag.toUpperCase())
      el.ownerDocument = docObj
      return el
    },
    createElementNS(_ns: string, tag: string) {
      return docObj.createElement(tag)
    },
    createTextNode(text: string) {
      const node = new MiniNode(3, "#text")
      node.nodeValue = String(text)
      node.ownerDocument = docObj
      return node
    },
    createComment(text: string) {
      const node = new MiniNode(8, "#comment")
      node.nodeValue = String(text)
      node.ownerDocument = docObj
      return node
    },
  })

  docElement.ownerDocument = docObj
  body.ownerDocument = docObj
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as Record<string, unknown>).HTMLFormElement = FakeHTMLFormElement
  ;(globalThis as Record<string, unknown>).HTMLInputElement = FakeHTMLInputElement
  ;(globalThis as Record<string, unknown>).window = fakeWin
  ;(globalThis as Record<string, unknown>).document = docObj

  const container = docObj.createElement("div")
  body.appendChild(container)
  const root = createRoot(container as never)

  return {
    container,
    docElement,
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
      ;(globalThis as Record<string, unknown>).HTMLFormElement = prevForm
      ;(globalThis as Record<string, unknown>).HTMLInputElement = prevInput
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).document = prevDoc
    },
  }
}

let activeUnmount: (() => Promise<void>) | undefined
afterEach(async () => {
  if (activeUnmount) {
    const fn = activeUnmount
    activeUnmount = undefined
    await fn()
  }
})

function DummyIcon() {
  return null
}

function BackLayerProbe() {
  const [open, setOpen] = useState(true)
  useBackLayer(() => setOpen(false), open)
  return <span>{open ? "BACK_LAYER_OPEN" : "BACK_LAYER_CLOSED"}</span>
}

describe("@orahako/ui-shell unit helpers", () => {
  it("validates manifest, appearance store, card CSS variables, and background media controller", async () => {
    const validated = validatePluginManifest(manifest)
    expect(validated.id).toBe(SHELL_PLUGIN_ID)
    expect(validated.kind).toBe("shell")
    expect(validated.required).toBe(true)
    expect(validated.blobQuotaMB).toBe(32)
    expect(validated.inject).toEqual([
      "ui",
      "slots",
      "router",
      "navigation",
      "i18n",
      "storage",
      "native",
      "packageRuntime",
      "appearance",
    ])

    const store = appearanceStore.create()
    store.actions.setCardStyle("glass")
    store.actions.setCardOpacity(80)
    store.actions.setBackgroundStyle("blur-overlay")
    store.actions.setBackgroundOverlayOpacity(60)
    store.actions.setBackgroundBlurAmount(24)
    store.actions.setSidebarWidth(500) // clamped to MAX_SIDEBAR_WIDTH (384)

    expect(store.source.getSnapshot()).toMatchObject({
      cardStyle: "glass",
      cardOpacity: 80,
      backgroundStyle: "blur-overlay",
      backgroundOverlayOpacity: 60,
      backgroundBlurAmount: 24,
      sidebarWidth: 384,
    })

    expect(store.source.getSnapshot()).not.toHaveProperty("defaultLandingPage")
    expect(computeCardBgOpacity(false, "glass", 80)).toBe("1")
    expect(computeCardBgOpacity(true, "solid", 80)).toBe("1")
    expect(computeCardBgOpacity(true, "translucent", 80)).toBe("0.8")
    expect(computeCardBgOpacity(true, "glass", 80)).toBe("0.7")
    const glassCss = buildCardStyleCss("glass", 90)
    expect(glassCss).toContain("backdrop-filter: blur(12px)")
    expect(glassCss).toContain(
      ".bg-schedule-1 { background-color: color-mix(in oklch, var(--schedule-1) 86%, transparent) !important; }"
    )
    const translucentCss = buildCardStyleCss("translucent", 75)
    expect(translucentCss).toContain("75%")
    expect(translucentCss).toContain(
      ".bg-schedule-8 { background-color: color-mix(in oklch, var(--schedule-8) 84%, transparent) !important; }"
    )
    expect(buildCardStyleCss("solid", 100)).toBe("")
    store.dispose()

    const media = new BackgroundMediaController({ blobs: createMemoryBlobStorage() })
    const sampleDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    const token = await media.saveDataUrl(sampleDataUrl)
    expect(token).toBeTruthy()
    const savedUrl = media.urlSource.getSnapshot()
    expect(savedUrl).toBeTruthy()

    // Re-syncing the same token (e.g. when unrelated appearance sliders change) must be a no-op.
    const urlChangeSpy = vi.fn()
    const unsubMedia = media.urlSource.subscribe(urlChangeSpy)
    await media.syncToken(token)
    await media.syncToken(token)
    expect(urlChangeSpy).not.toHaveBeenCalled()
    expect(media.urlSource.getSnapshot()).toBe(savedUrl)

    // Saving a replacement image forces an update even though the storage token stays the same.
    const secondDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    await media.saveDataUrl(secondDataUrl)
    expect(urlChangeSpy).toHaveBeenCalledTimes(1)
    expect(media.urlSource.getSnapshot()).not.toBe(savedUrl)
    unsubMedia()

    await media.remove()
    expect(media.urlSource.getSnapshot()).toBeNull()
    media.dispose()
  })

  it("handles parseDeepLink, warm/cold native deep-link routing, and native.webview@1 initSafeArea + check", async () => {
    const navigation = {
      resolve: (id: string) =>
        id === "schedule"
          ? { pluginId: "orahako.schedule", pageId: "index", source: "page" as const }
          : undefined,
      sources: () => ({ pages: [], navigation: [], fallbackHref: "/?route=me" }),
    }

    expect(parseDeepLink("orahako://schedule", navigation, "orahako")).toBe(
      "/?plugin=orahako.schedule&page=index"
    )
    expect(parseDeepLink("other://schedule", navigation, "orahako")).toBeNull()

    const router = new PluginRouter({
      initialHref: "/?plugin=orahako.profile&page=me",
      window: null,
      hardwareBack: null,
    })
    let warmUrlHandler: ((ev: { readonly url: string }) => void) | undefined
    const removeSpy = vi.fn(async () => {})

    const disposeDeepLink = attachDeepLinkListener({
      isNative: () => true,
      scheme: "orahako",
      navigation,
      router,
      appAdapter: {
        async onUrlOpen(fn) {
          warmUrlHandler = fn
          return { remove: removeSpy }
        },
        async getLaunchUrl() {
          return { url: "orahako://schedule" }
        },
      },
    })

    await vi.waitFor(() =>
      expect(router.current.getSnapshot().href).toBe("/?plugin=orahako.schedule&page=index")
    )

    // Duplicate warm URL to current destination is ignored cleanly
    const pushSpy = vi.spyOn(router, "push")
    warmUrlHandler?.({ url: "orahako://schedule" })
    expect(pushSpy).not.toHaveBeenCalled()

    disposeDeepLink()
    expect(removeSpy).toHaveBeenCalledOnce()
    router.dispose()

    // Test native.webview@1 initSafeArea (mount + resize) and check(locale)
    const invokedCalls: Array<{ id: string; method: string; payload?: Record<string, unknown> }> =
      []
    let resizeHandler: (() => void) | undefined
    const mockCapabilities: PluginNativeCapabilityService = {
      list: () => [{ id: "native.webview", version: 1, methods: ["initSafeArea", "check"] }],
      has: (id) => id === NATIVE_WEBVIEW_CAPABILITY,
      acquire: async () => async () => {},
      invoke: async <T,>(id: string, method: string, payload?: Record<string, unknown>) => {
        invokedCalls.push({ id, method, ...(payload !== undefined ? { payload } : {}) })
        return {} as T
      },
    }
    const mockNative: PluginNativeService = {
      isNative: true,
      platform: "android",
      capabilities: mockCapabilities,
      onForeground: () => () => {},
      getDeviceInfo: async () => undefined,
      saveImage: async () => ({ uri: "" }),
      requestNotificationPermission: async () => true,
      requestExactAlarmPermission: async () => true,
      requestBatteryOptimizationExemption: async () => true,
    }

    const disposeWebView = attachNativeWebViewLifecycle({
      native: mockNative,
      getLocale: () => "zh",
      targetWindow: {
        addEventListener(_type, fn) {
          resizeHandler = fn
        },
        removeEventListener() {
          resizeHandler = undefined
        },
      },
    })

    expect(invokedCalls).toEqual([
      { id: "native.webview@1", method: "initSafeArea" },
      { id: "native.webview@1", method: "check", payload: { locale: "zh" } },
    ])
    resizeHandler?.()
    expect(invokedCalls).toHaveLength(3)
    expect(invokedCalls[2]).toEqual({ id: "native.webview@1", method: "initSafeArea" })

    disposeWebView()
    expect(resizeHandler).toBeUndefined()

    // Android Capacitor 9 hosts handle safe-area insets natively and omit initSafeArea.
    const androidCalls: Array<{ id: string; method: string; payload?: Record<string, unknown> }> =
      []
    let androidResizeRegistered = false
    let triggerForeground: (() => void) | undefined
    const prevDoc = globalThis.document
    const prevRaf = globalThis.requestAnimationFrame
    const prevCaf = globalThis.cancelAnimationFrame
    const styleProps = new Map<string, string>()
    const rafQueue = new Map<number, FrameRequestCallback>()
    let nextRafId = 1

    const globals = globalThis as Record<string, unknown>
    globals.document = {
      documentElement: {
        style: {
          setProperty: (k: string, v: string) => styleProps.set(k, v),
          removeProperty: (k: string) => styleProps.delete(k),
        },
      },
    }
    globals.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafQueue.set(id, cb)
      return id
    }
    globals.cancelAnimationFrame = (id: number) => {
      rafQueue.delete(id)
    }

    try {
      const disposeAndroidWebView = attachNativeWebViewLifecycle({
        native: {
          ...mockNative,
          onForeground: (listener) => {
            triggerForeground = listener
            return () => {
              triggerForeground = undefined
            }
          },
          capabilities: {
            ...mockCapabilities,
            list: () => [
              { id: "native.webview", version: 1, methods: ["check", "setSystemBarAppearance"] },
            ],
            invoke: async <T,>(id: string, method: string, payload?: Record<string, unknown>) => {
              androidCalls.push({ id, method, ...(payload !== undefined ? { payload } : {}) })
              return {} as T
            },
          },
        },
        getLocale: () => "zh",
        targetWindow: {
          addEventListener() {
            androidResizeRegistered = true
          },
          removeEventListener() {
            androidResizeRegistered = false
          },
        },
      })

      expect(androidCalls).toEqual([
        { id: "native.webview@1", method: "check", payload: { locale: "zh" } },
      ])
      expect(androidResizeRegistered).toBe(false)

      // Returning to foreground nudges compositor opacity for one frame then clears it cleanly.
      triggerForeground?.()
      expect(rafQueue.size).toBe(1)
      const [firstId, firstCb] = Array.from(rafQueue.entries())[0]!
      rafQueue.delete(firstId)
      firstCb(16)
      expect(styleProps.get("opacity")).toBe("0.999")
      expect(rafQueue.size).toBe(1)
      const [secondId, secondCb] = Array.from(rafQueue.entries())[0]!
      rafQueue.delete(secondId)
      secondCb(32)
      expect(styleProps.has("opacity")).toBe(false)

      // Disposing mid-nudge cancels pending frame and restores opacity immediately.
      triggerForeground?.()
      const [midId, midCb] = Array.from(rafQueue.entries())[0]!
      rafQueue.delete(midId)
      midCb(48)
      expect(styleProps.get("opacity")).toBe("0.999")
      disposeAndroidWebView()
      expect(styleProps.has("opacity")).toBe(false)
      expect(rafQueue.size).toBe(0)
      expect(triggerForeground).toBeUndefined()
    } finally {
      globals.document = prevDoc
      globals.requestAnimationFrame = prevRaf
      globals.cancelAnimationFrame = prevCaf
    }
  })
})

describe("Non-Academic Community Composition Integration (<OrahakoApp />)", () => {
  it("boots runtime-* + ui-shell + ui-settings + ui-profile + theme-default + community plugins with ZERO academic services", async () => {
    const dom = mountShellDom()
    activeUnmount = dom.unmount

    const communityDict = defineDictionary({
      zh: {
        board: "社区广场",
        chat: "讨论组",
        catTitle: "社区偏好",
        catDesc: "管理社区通知与版式",
        catPanel: "社区面板已挂载",
      },
      en: {
        board: "Community Board",
        chat: "Discussion",
        catTitle: "Community Preferences",
        catDesc: "Manage community layout",
        catPanel: "CommunityPanelMounted",
      },
    })

    // Community feature plugin with:
    // - shell.gate chain wrapper
    // - shell.banner, shell.activity, shell.header.actions, shell.overlay contributions
    // - app navigation + plugin-scoped mobile tab navigation (`scope: "plugin"`)
    // - fullscreen subpage
    // - settings category bridged into `settings.category.panel`
    // - custom Sakura theme
    const communityPlugin = definePlugin({
      manifest: {
        id: "community.forum",
        name: "Community Forum",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        providerIndependent: true,
      },
      inject: ["ui", "slots", "settings"],
      apply(ctx) {
        ctx.ui.registerTheme({
          id: "sakura",
          name: "樱花粉",
          css: ":root { --primary: oklch(0.7 0.2 350); }",
        })

        ctx.ui.registerPage(
          {
            id: "board",
            route: "board",
            titleKey: "board",
            requiresProvider: false,
            primary: true,
            dictionary: communityDict,
          },
          (props) => <div>FORUM_BOARD:{props.t("board")}</div>
        )

        ctx.ui.registerPage(
          {
            id: "chat",
            titleKey: "chat",
            requiresProvider: false,
            parent: "board",
            fullscreen: true,
            dictionary: communityDict,
          },
          (props) => (
            <div>
              FORUM_CHAT:{props.t("chat")}:<BackLayerProbe />
            </div>
          )
        )

        ctx.ui.registerNavigation({
          id: "forum",
          titleKey: "board",
          page: "board",
          icon: DummyIcon,
          group: "main",
          order: 10,
          primary: true,
        })

        // Scoped plugin navigation replaces mobile bottom tabs while community.forum is active!
        ctx.ui.registerNavigation({
          id: "forum-tab-board",
          scope: "plugin",
          titleKey: "board",
          page: "board",
          icon: DummyIcon,
          order: 1,
        })
        ctx.ui.registerNavigation({
          id: "forum-tab-chat",
          scope: "plugin",
          titleKey: "chat",
          page: "chat",
          icon: DummyIcon,
          order: 2,
        })

        ctx.slots.inject("shell.gate", () =>
          ctx.slots.register({ id: "community-gate", slot: "shell.gate", order: 10 }, (props) => (
            <div data-community-gate="pass">{props.children}</div>
          ))
        )

        ctx.slots.inject("shell.banner", () =>
          ctx.slots.register({ id: "community-banner", slot: "shell.banner" }, () => (
            <div>COMMUNITY_BANNER</div>
          ))
        )

        ctx.slots.inject("shell.activity", () =>
          ctx.slots.register({ id: "community-activity", slot: "shell.activity" }, () => (
            <span>ACTIVITY_DOT</span>
          ))
        )

        ctx.slots.inject("shell.header.actions", () =>
          ctx.slots.register(
            { id: "community-header-action", slot: "shell.header.actions" },
            () => <span>HEADER_ACTION</span>
          )
        )

        ctx.slots.inject("shell.overlay", () =>
          ctx.slots.register({ id: "community-overlay", slot: "shell.overlay" }, () => (
            <div>COMMUNITY_OVERLAY</div>
          ))
        )

        ctx.settings.registerCategory(
          {
            id: "community-prefs",
            titleKey: "catTitle",
            descriptionKey: "catDesc",
            icon: DummyIcon,
            dictionary: communityDict,
          },
          (props) => <div>{props.t("catPanel")}</div>
        )
      },
    })

    const source: CompositionSource = {
      appVersion: "0.16.0",
      appBuild: "community-1",
      composition: {
        id: "community.app",
        version: 1,
        defaults: {
          shell: "orahako.shell:default",
          landing: "board",
        },
        plugins: [
          { id: "orahako.runtime.storage", protected: true },
          { id: "orahako.runtime.appearance", protected: true },
          { id: "orahako.runtime.slots", protected: true },
          { id: "orahako.runtime.ui", protected: true },
          { id: "orahako.runtime.i18n", protected: true },
          { id: "orahako.runtime.router", protected: true, config: { initialHref: "/" } },
          { id: "orahako.runtime.navigation", protected: true },
          { id: "orahako.runtime.settings", protected: true },
          { id: "orahako.runtime.http", protected: true },
          { id: "orahako.runtime.native", protected: true },
          {
            id: SHELL_PLUGIN_ID,
            protected: true,
            config: {
              appName: "社区盒",
              appNameEn: "CommunityBox",
              appIconUrl: "https://example.com/orahako-icon.png",
            },
          },
          { id: SETTINGS_PLUGIN_ID, protected: true },
          {
            id: PROFILE_PLUGIN_ID,
            protected: true,
            config: { appName: "社区盒", appNameEn: "CommunityBox" },
          },
          { id: "orahako.theme.default", protected: true },
          { id: "community.forum" },
        ],
      },
      plugins: [
        storageRuntimePlugin,
        appearanceRuntimePlugin,
        slotRegistryPlugin,
        uiRegistryPlugin,
        i18nRegistryPlugin,
        routerRuntimePlugin,
        navigationRuntimePlugin,
        settingsRegistryPlugin,
        httpRuntimePlugin,
        nativeRuntimePlugin,
        uiShellPlugin,
        uiSettingsPlugin,
        uiProfilePlugin,
        themeDefaultPlugin,
        communityPlugin,
      ],
    }

    const host = new PluginHost(source, { platformModules: {} })
    await host.bootstrap()

    // Verify ZERO academic services exist on plugin context AND zero load errors occurred!
    expect(host.loadErrors.size).toBe(0)
    expect(host.runtime.context.get("providers")).toBeUndefined()
    expect(host.runtime.context.get("provider")).toBeUndefined()
    expect(host.runtime.context.get("session")).toBeUndefined()
    expect(host.runtime.context.get("query")).toBeUndefined()

    const router = host.runtime.context.get("router") as PluginRouter

    // A stored startup preference wins over the composition default landing.
    host.preferences.setStartupPage("settings")
    await dom.render(<OrahakoApp host={host} />)
    expect(router.current.getSnapshot().href).toBe("/?plugin=orahako.settings&page=settings")

    // Clearing the preference falls back to defaults.landing (`board`).
    await act(async () => {
      host.preferences.setStartupPage(undefined)
      router.push("/")
    })
    expect(router.current.getSnapshot().href).toBe("/?plugin=community.forum&page=board")

    // 1. With no startup preference, root launch falls back to `board`, wrapped in
    // `shell.gate`, with sidebar footer & plugin-scoped mobile bottom nav!
    expect(dom.container.toHtml()).toContain('data-community-gate="pass"')
    expect(dom.container.textContent).toContain("社区盒")
    expect(dom.container.textContent).toContain("FORUM_BOARD:社区广场")
    expect(dom.container.findByAttr("data-shell-app-icon")?.getAttribute("src")).toBe(
      "https://example.com/orahako-icon.png"
    )
    expect(dom.container.findByAttr("data-shell-brand-mark")).toBeUndefined()
    const sidebarMenuButton = dom.container.findByAttr("data-sidebar", "menu-button")
    expect(sidebarMenuButton?.getAttribute("class")).toContain(
      "group-data-[collapsible=icon]:hover:translate-x-0"
    )
    expect(
      dom.container.findByAttr("data-slot", "sidebar-content")?.getAttribute("class")
    ).toContain("group-data-[collapsible=icon]:overflow-y-auto")
    expect(dom.container.textContent).toContain("COMMUNITY_BANNER")
    expect(dom.container.findByAttr("data-shell-banners")?.getAttribute("class")).toContain(
      "empty:hidden"
    )
    // The responsive header mounts each slot contribution exactly once across breakpoints.
    expect(dom.container.toHtml().match(/ACTIVITY_DOT/g)).toHaveLength(1)
    expect(dom.container.toHtml().match(/HEADER_ACTION/g)).toHaveLength(1)
    const shellMain = dom.container.findByAttr("data-shell-main")
    expect(shellMain?.getAttribute("class")).toContain("md:h-dvh")
    expect(shellMain?.getAttribute("class")).toContain("md:overflow-y-auto")
    const shellHeader = dom.container.findByAttr("data-shell-header")
    expect(shellHeader).toBeDefined()
    expect(shellHeader?.getAttribute("data-mobile-header")).toBe("large")
    expect(shellHeader?.getAttribute("class")).toContain(
      "max-md:data-[scrolled=true]:h-[calc(3rem+var(--safe-area-inset-top,env(safe-area-inset-top,0px)))]"
    )
    expect(shellHeader?.getAttribute("class")).toContain("md:sticky")
    expect(shellHeader?.getAttribute("class")).toContain("md:backdrop-blur-xl")
    expect(shellHeader?.getAttribute("class")).toContain("md:bg-background/80")
    expect(shellHeader?.getAttribute("class")).not.toContain("md:border-b")
    expect(shellHeader?.getAttribute("class")).toContain("md:pt-4 md:pb-4")
    expect(shellHeader?.getAttribute("class")).not.toContain("md:pt-0")
    const headerScrim = shellHeader?.findByAttr("data-shell-header-scrim")
    expect(headerScrim).toBeDefined()
    expect(headerScrim?.getAttribute("class")).toContain("md:hidden")
    const sidebarContainer = dom.container.findByAttr("data-slot", "sidebar-container")
    expect(sidebarContainer?.getAttribute("class")).toContain("group-data-[side=left]:border-r-0")
    // Profile's `me` nav item sets `sidebar: false` so desktop sidebar doesn't duplicate SidebarProfileFooter.
    const sidebarContent = dom.container.findByAttr("data-slot", "sidebar-content")
    expect(sidebarContent?.textContent).not.toContain("我的")
    expect(dom.container.findByAttr("data-sidebar-profile-footer")).toBeDefined()
    expect(dom.container.textContent).toContain("COMMUNITY_OVERLAY")
    // Plugin-scoped mobile bottom nav AND inline desktop header tabs both show `社区广场` and `讨论组` while `community.forum` is active,
    // and desktop back button stays hidden on top-level sidebar/tab landing pages!
    expect(dom.container.textContent).toContain("讨论组")
    const desktopPluginTabs = shellHeader?.findByAttr("data-shell-plugin-tabs")
    expect(desktopPluginTabs).toBeDefined()
    expect(desktopPluginTabs?.textContent).toContain("社区广场")
    expect(desktopPluginTabs?.textContent).toContain("讨论组")
    expect(desktopPluginTabs?.getAttribute("class")).toContain("md:flex")
    expect(dom.container.findByAttr("data-shell-desktop-back")).toBeUndefined()

    // Theme selection is a single host preference rendered by OrahakoApp, not a shell-local channel.
    await act(async () => {
      host.preferences.setActiveTheme("community.forum:sakura")
    })
    expect(dom.container.toHtml()).toContain('data-plugin-theme="community.forum:sakura"')
    expect(dom.container.toHtml()).toContain("--primary: oklch(0.7 0.2 350)")
    expect(dom.container.toHtml()).not.toContain("data-shell-theme=")
    await act(async () => {
      host.preferences.setActiveTheme("")
    })
    expect(dom.container.toHtml()).not.toContain("data-plugin-theme")

    // 2. Navigate to fullscreen subpage `chat` -> hides mobile bottom nav & desktop plugin tabs, shows back buttons!
    await act(async () => {
      router.push({ pluginId: "community.forum", pageId: "chat" })
    })
    expect(dom.container.textContent).toContain("FORUM_CHAT:讨论组")
    expect(dom.container.findByAttr("data-shell-back")).toBeDefined()
    expect(dom.container.findByAttr("data-shell-desktop-back")).toBeDefined()
    expect(dom.container.findByAttr("data-shell-bottom-nav")).toBeUndefined()
    expect(dom.container.findByAttr("data-shell-plugin-tabs")).toBeUndefined()
    expect(dom.container.textContent).toContain("BACK_LAYER_OPEN")

    await act(async () => {
      router.back()
    })
    expect(dom.container.textContent).toContain("BACK_LAYER_CLOSED")
    expect(router.current.getSnapshot().pageId).toBe("chat")

    await act(async () => {
      router.back()
    })
    expect(router.current.getSnapshot().pageId).toBe("board")
    expect(dom.container.findByAttr("data-shell-bottom-nav")).toBeDefined()

    // 3. Settings links to a standalone theme page with live, scoped previews.
    await act(async () => {
      router.push("/?route=settings")
    })
    expect(router.current.getSnapshot().href).toBe("/?plugin=orahako.settings&page=settings")
    expect(dom.container.textContent).toContain("深浅模式")
    expect(dom.container.textContent).toContain("默认主题")
    expect(dom.container.textContent).toContain("背景")
    expect(dom.container.textContent).toContain("动态配色")
    expect(dom.container.textContent).toContain("已关闭")
    expect(dom.container.findByAttr("data-settings-dynamic-color-link")?.getAttribute("href")).toBe(
      "/?route=dynamic-color"
    )
    expect(dom.container.textContent).toContain("自定义头像")
    expect(dom.container.textContent).toContain("社区偏好")
    expect(dom.container.findByAttr("data-settings-theme-link")?.getAttribute("href")).toBe(
      "/?route=theme"
    )
    expect(dom.container.findByAttr("data-settings-custom-theme")).toBeUndefined()

    await act(async () => {
      router.push({ route: "theme" })
    })
    expect(dom.container.findByAttr("data-page", "theme")).toBeDefined()
    expect(dom.container.textContent).toContain("默认主题")
    expect(dom.container.textContent).toContain("樱花粉")
    expect(dom.container.toHtml().match(/<iframe data-theme-preview="\d+"/g)).toHaveLength(2)
    expect(dom.container.toHtml()).toContain("sandbox")
    expect(dom.container.toHtml()).toContain(":root { --primary: oklch(0.7 0.2 350); }")

    await act(async () => {
      router.push({ route: "dynamic-color" })
    })
    expect(router.current.getSnapshot().href).toBe("/?plugin=orahako.shell&page=dynamic-color")
    expect(dom.container.findByAttr("data-page", "dynamic-color")).toBeDefined()
    expect(dom.container.findByAttr("data-dynamic-color-preview")).toBeDefined()
    expect(dom.container.findByAttr("data-dynamic-color-custom")).toBeDefined()
    expect(
      dom.container.findByAttr("data-dynamic-color-picker-swatch")?.style.backgroundColor
    ).toBe("#e46b8e")
    expect(dom.container.findByAttr("role", "dialog")).toBeUndefined()

    await act(async () => {
      changeReactInput(dom.container.findByAttr("data-dynamic-color-hex"), "#3b82d6")
    })
    expect(
      dom.container.findByAttr("data-dynamic-color-picker-swatch")?.style.backgroundColor
    ).toBe("#3b82d6")
    expect(
      getReactProps<{ value: string }>(dom.container.findByAttr("data-dynamic-color-native-picker"))
        .value
    ).toBe("#3b82d6")

    await act(async () => {
      endReactSlider(dom.container.findByAttr("data-dynamic-color-hue"))
    })
    const hueChroma = Number(
      dom.container.findByAttr("data-dynamic-color-chroma-value")?.textContent
    )
    expect(dom.container.findByAttr("data-dynamic-color-hue-value")?.textContent).toBe("359°")
    expect(
      dom.container.findByAttr("data-dynamic-color-picker-swatch")?.style.backgroundColor
    ).toBe(oklchToHex(0.58, hueChroma / 100, 359))
    expect(dom.container.findByAttr("data-dynamic-color-chroma-track")?.style.background).toBe(
      "linear-gradient(to right, oklch(0.58 0.05 359), oklch(0.58 0.20 359))"
    )

    await act(async () => {
      endReactSlider(dom.container.findByAttr("data-dynamic-color-chroma"))
    })
    expect(
      dom.container.findByAttr("data-dynamic-color-picker-swatch")?.style.backgroundColor
    ).toBe(oklchToHex(0.58, 0.2, 359))

    // 4. Navigate to bridged category detail page -> renders `Community Preferences` panel via `settings.category.panel`!
    await act(async () => {
      router.push("/?plugin=orahako.settings&page=category&category=community-prefs")
    })
    expect(dom.container.textContent).toContain("社区面板已挂载")

    // 5. Navigate to Background page -> renders upload & style controls from ui-shell!
    await act(async () => {
      router.push({ route: "background" })
    })
    expect(router.current.getSnapshot().href).toBe("/?plugin=orahako.shell&page=background")
    expect(dom.container.textContent).toContain("背景设置")
    expect(dom.container.textContent).toContain("毛玻璃遮罩")
    expect(dom.container.textContent).toContain("卡片样式")
    expect(dom.container.findByAttr("data-page", "background")).toBeDefined()
    expect(dom.container.textContent).not.toContain("动态配色")
    expect(dom.container.findByAttr("data-dynamic-color-custom")).toBeUndefined()
    expect(dom.container.findByAttr("role", "dialog")).toBeUndefined()

    await act(async () => {
      router.push({ route: "me" })
    })
    expect(dom.container.findByAttr("data-shell-theme-toggle")).toBeDefined()

    // 6. Switch locale to English -> full app re-renders in English!
    await act(async () => {
      host.i18n?.setLocale("en")
    })
    expect(renderToStaticMarkup(<OrahakoApp host={host} />)).toContain("Preferences")

    activeUnmount = undefined
    await dom.unmount()
    host.dispose()
  })

  it("uses pure-CSS enter/glass page transitions with zero capture delay and zero Backdrop Roots above glass cards", async () => {
    // 1. Style and helper invariants
    expect(PAGE_TRANSITION_STYLE).toContain('data-shell-transition="enter"')
    expect(PAGE_TRANSITION_STYLE).toContain('data-shell-transition="glass"')
    expect(PAGE_TRANSITION_STYLE).toContain(".bg-card:not(.bg-card .bg-card)")
    expect(PAGE_TRANSITION_STYLE).toContain(":has(.bg-card):not(.bg-card):not(.bg-card *)")
    expect(PAGE_TRANSITION_STYLE).not.toMatch(/\bfilter\s*:/)
    expect(PAGE_TRANSITION_STYLE).not.toContain("view-transition")

    // Overlays inline in the outlet (grade gacha) must not receive the page fade: the
    // selector would otherwise fade the hidden card back and leak the grade.
    expect(PAGE_TRANSITION_STYLE).toContain(':not(:where([role="dialog"], [role="dialog"] *))')
    expect(
      resolvePageOutletTransitionMode({
        fullscreen: false,
        hasBackground: true,
        isGlassCards: true,
      })
    ).toBe("glass")
    expect(
      resolvePageOutletTransitionMode({
        fullscreen: false,
        hasBackground: true,
        isGlassCards: false,
      })
    ).toBe("enter")
    expect(
      resolvePageOutletTransitionMode({
        fullscreen: false,
        hasBackground: false,
        isGlassCards: true,
      })
    ).toBe("enter")
    expect(
      resolvePageOutletTransitionMode({
        fullscreen: true,
        hasBackground: true,
        isGlassCards: true,
      })
    ).toBe("none")

    // 2. Mounted shell switches routes immediately with zero blank capture state
    const dom = mountShellDom()
    activeUnmount = dom.unmount

    const pagesPlugin = definePlugin({
      manifest: {
        id: "demo.transition",
        name: "Transition Demo",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        inject: ["ui", "navigation"],
      },
      inject: ["ui", "navigation"] as const,
      apply(ctx) {
        ctx.ui.registerPage(
          { id: "alpha", route: "alpha", title: "Alpha", root: true, requiresProvider: false },
          () => <div>PAGE_ALPHA</div>
        )
        ctx.ui.registerPage(
          { id: "beta", route: "beta", title: "Beta", requiresProvider: false },
          () => <div>PAGE_BETA</div>
        )
        ctx.ui.registerPage(
          {
            id: "full",
            route: "full",
            title: "Full",
            fullscreen: true,
            requiresProvider: false,
          },
          () => <div>PAGE_FULL</div>
        )
        ctx.ui.registerPage(
          {
            id: "reader",
            title: "Reader",
            parent: "beta",
            immersive: true,
            requiresProvider: false,
          },
          () => <div>PAGE_READER</div>
        )
      },
    })

    const host = new PluginHost(
      {
        appVersion: "1.0.0",
        appBuild: "test-transition",
        composition: {
          version: 1,
          id: "test.transition",
          defaults: {
            shell: `${SHELL_PLUGIN_ID}:default`,
            landing: "alpha",
          },
          plugins: [
            { id: "orahako.runtime.storage", protected: true },
            { id: "orahako.runtime.appearance", protected: true },
            { id: "orahako.runtime.slots", protected: true },
            { id: "orahako.runtime.ui", protected: true },
            { id: "orahako.runtime.i18n", protected: true },
            { id: "orahako.runtime.router", protected: true },
            { id: "orahako.runtime.navigation", protected: true },
            { id: "orahako.runtime.native", protected: true },
            { id: SHELL_PLUGIN_ID, protected: true },
            { id: "orahako.theme.default", protected: true },
            { id: "demo.transition" },
          ],
        },
        plugins: [
          storageRuntimePlugin,
          appearanceRuntimePlugin,
          slotRegistryPlugin,
          uiRegistryPlugin,
          i18nRegistryPlugin,
          routerRuntimePlugin,
          navigationRuntimePlugin,
          nativeRuntimePlugin,
          uiShellPlugin,
          themeDefaultPlugin,
          pagesPlugin,
        ],
      },
      { platformModules: {} }
    )
    await host.bootstrap()
    const router = host.runtime.context.get("router") as PluginRouter

    await dom.render(<OrahakoApp host={host} />)
    expect(dom.container.textContent).toContain("PAGE_ALPHA")
    expect(
      dom.container.findByAttr("data-shell-page-outlet")?.getAttribute("data-shell-transition")
    ).toBe("enter")

    // Navigate Alpha -> Beta: renders Beta immediately on the first commit with `enter` mode.
    await act(async () => {
      router.push({ pluginId: "demo.transition", pageId: "beta" })
    })
    const shellMain = dom.container.findByAttr("data-shell-main")
    const mainClasses = (shellMain?.getAttribute("class") ?? "").split(/\s+/)
    expect(mainClasses).toContain("overflow-clip")
    expect(mainClasses).not.toContain("md:overflow-auto")
    expect(mainClasses).not.toContain("overflow-x-hidden")
    const betaOutlet = dom.container.findByAttr("data-shell-page-outlet")
    expect(dom.container.textContent).toContain("PAGE_BETA")
    expect(betaOutlet?.hasAttribute("data-shell-capturing")).toBe(false)
    expect(betaOutlet?.getAttribute("data-shell-transition")).toBe("enter")

    // Fullscreen route omits page transition attribute.
    await act(async () => {
      router.push({ pluginId: "demo.transition", pageId: "full" })
    })
    expect(dom.container.textContent).toContain("PAGE_FULL")
    expect(
      dom.container.findByAttr("data-shell-page-outlet")?.getAttribute("data-shell-transition")
    ).toBeNull()
    expect(dom.container.findByAttr("data-shell-header")).toBeDefined()

    await act(async () => {
      router.push({ pluginId: "demo.transition", pageId: "reader" })
    })
    expect(dom.container.textContent).toContain("PAGE_READER")
    expect(dom.container.findByAttr("data-shell-header")).toBeUndefined()
    expect(dom.container.findByAttr("data-sidebar")).toBeUndefined()
    await act(async () => {
      router.back()
    })
    expect(dom.container.textContent).toContain("PAGE_FULL")
    expect(dom.container.findByAttr("data-shell-header")).toBeDefined()

    activeUnmount = undefined
    await dom.unmount()
    await host.dispose()
  })

  it("renders unified header refresh button for pages declaring pullRefresh and manages refreshing state", async () => {
    const dom = mountShellDom()
    activeUnmount = dom.unmount

    let resolveFeedRefresh: (() => void) | undefined
    const feedRefresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFeedRefresh = resolve
        })
    )
    const canvasRefresh = vi.fn(() => Promise.reject(new Error("network failed")))

    const pagesPlugin = definePlugin({
      manifest: {
        id: "demo.refresh",
        name: "Refresh Demo",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        inject: ["ui"],
      },
      inject: ["ui"] as const,
      apply(ctx) {
        ctx.ui.registerPage(
          {
            id: "static",
            route: "static",
            title: "Static",
            root: true,
            requiresProvider: false,
          },
          () => <div>PAGE_STATIC</div>
        )
        ctx.ui.registerPage(
          {
            id: "feed",
            route: "feed",
            title: "Feed",
            requiresProvider: false,
            pullRefresh: { onRefresh: feedRefresh },
          },
          () => <div>PAGE_FEED</div>
        )
        ctx.ui.registerPage(
          {
            id: "canvas",
            route: "canvas",
            title: "Canvas",
            requiresProvider: false,
            pullRefresh: { onRefresh: canvasRefresh, gesture: false },
          },
          () => <div>PAGE_CANVAS</div>
        )
      },
    })

    const triggerReactClick = (node: MiniNode | undefined): void => {
      if (!node) throw new Error("Expected node to click")
      const record = node as unknown as Record<string, unknown>
      for (const [key, val] of Object.entries(record)) {
        if (key.startsWith("__reactProps$") && typeof val === "object" && val !== null) {
          const onClick = (val as { onClick?: (event: unknown) => void }).onClick
          onClick?.({ preventDefault() {}, stopPropagation() {} })
          return
        }
      }
      throw new Error("No React onClick handler found on node")
    }

    const host = new PluginHost(
      {
        appVersion: "1.0.0",
        appBuild: "test-shell-refresh",
        composition: {
          version: 1,
          id: "test.shell.refresh",
          defaults: {
            shell: `${SHELL_PLUGIN_ID}:default`,
            landing: "static",
          },
          plugins: [
            { id: "orahako.runtime.storage", protected: true },
            { id: "orahako.runtime.appearance", protected: true },
            { id: "orahako.runtime.slots", protected: true },
            { id: "orahako.runtime.ui", protected: true },
            { id: "orahako.runtime.i18n", protected: true },
            { id: "orahako.runtime.router", protected: true },
            { id: "orahako.runtime.navigation", protected: true },
            { id: "orahako.runtime.native", protected: true },
            { id: SHELL_PLUGIN_ID, protected: true },
            { id: "orahako.theme.default", protected: true },
            { id: "demo.refresh" },
          ],
        },
        plugins: [
          storageRuntimePlugin,
          appearanceRuntimePlugin,
          slotRegistryPlugin,
          uiRegistryPlugin,
          i18nRegistryPlugin,
          routerRuntimePlugin,
          navigationRuntimePlugin,
          nativeRuntimePlugin,
          uiShellPlugin,
          themeDefaultPlugin,
          pagesPlugin,
        ],
      },
      { platformModules: {} }
    )
    await host.bootstrap()
    const router = host.runtime.context.get("router") as PluginRouter

    // 1. Page without pullRefresh: no header refresh button.
    await dom.render(<OrahakoApp host={host} />)
    expect(dom.container.textContent).toContain("PAGE_STATIC")
    expect(dom.container.findByAttr("data-shell-refresh")).toBeUndefined()

    // 2. Page with default pullRefresh (gesture !== false): desktop-only header button + touch gesture wrapper.
    await act(async () => {
      router.push({ pluginId: "demo.refresh", pageId: "feed" })
    })
    expect(dom.container.textContent).toContain("PAGE_FEED")
    expect(dom.container.findByAttr("data-ptr-root")).toBeDefined()
    const feedSlot = dom.container.findByAttr("data-shell-refresh-slot")
    expect(feedSlot?.getAttribute("data-shell-refresh-slot")).toBe("desktop")
    expect(feedSlot?.getAttribute("class")).toContain("hidden")
    expect(feedSlot?.getAttribute("class")).toContain("md:flex")

    const feedBtn = dom.container.findByAttr("data-shell-refresh")
    expect(feedBtn).toBeDefined()
    expect(feedBtn?.hasAttribute("data-shell-refreshing")).toBe(false)

    // Clicking starts refresh, sets loading state, and blocks re-entry.
    await act(async () => {
      triggerReactClick(feedBtn)
      triggerReactClick(feedBtn)
    })
    expect(feedRefresh).toHaveBeenCalledTimes(1)
    expect(
      dom.container.findByAttr("data-shell-refresh")?.hasAttribute("data-shell-refreshing")
    ).toBe(true)

    // Resolving clears loading state.
    await act(async () => {
      resolveFeedRefresh?.()
      await Promise.resolve()
    })
    expect(
      dom.container.findByAttr("data-shell-refresh")?.hasAttribute("data-shell-refreshing")
    ).toBe(false)

    // Start another refresh and navigate away before it finishes: state resets cleanly.
    await act(async () => {
      triggerReactClick(dom.container.findByAttr("data-shell-refresh"))
    })
    expect(
      dom.container.findByAttr("data-shell-refresh")?.hasAttribute("data-shell-refreshing")
    ).toBe(true)
    const staleResolve = resolveFeedRefresh

    // 3. Page with pullRefresh.gesture === false: no touch gesture wrapper, header button shown on both mobile and desktop.
    await act(async () => {
      router.push({ pluginId: "demo.refresh", pageId: "canvas" })
    })
    expect(dom.container.textContent).toContain("PAGE_CANVAS")
    expect(dom.container.findByAttr("data-ptr-root")).toBeUndefined()
    const canvasSlot = dom.container.findByAttr("data-shell-refresh-slot")
    expect(canvasSlot?.getAttribute("data-shell-refresh-slot")).toBe("all")
    expect(canvasSlot?.getAttribute("class")).toContain("flex")
    expect(canvasSlot?.getAttribute("class")).not.toContain("hidden")
    expect(
      dom.container.findByAttr("data-shell-refresh")?.hasAttribute("data-shell-refreshing")
    ).toBe(false)

    // Settling the stale promise from the previous route does not affect the new page.
    await act(async () => {
      staleResolve?.()
      await Promise.resolve()
    })
    expect(
      dom.container.findByAttr("data-shell-refresh")?.hasAttribute("data-shell-refreshing")
    ).toBe(false)

    // Rejected onRefresh is swallowed and loading state resets cleanly.
    await act(async () => {
      triggerReactClick(dom.container.findByAttr("data-shell-refresh"))
      await Promise.resolve()
    })
    expect(canvasRefresh).toHaveBeenCalledTimes(1)
    expect(
      dom.container.findByAttr("data-shell-refresh")?.hasAttribute("data-shell-refreshing")
    ).toBe(false)

    activeUnmount = undefined
    await dom.unmount()
    await host.dispose()
  })

  it("extracts distinct OKLCH palettes from RGBA pixels, synthesizes safe light/dark CSS, and persists dynamic color settings", async () => {
    const pureBlue = srgbToOklch(37, 99, 235)
    expect(pureBlue.l).toBeGreaterThan(0.45)
    expect(pureBlue.c).toBeGreaterThan(0.15)
    expect(pureBlue.h).toBeGreaterThan(240)
    expect(pureBlue.h).toBeLessThan(280)

    // Grayscale + transparent image yields no chromatic seeds
    const grayPixels = new Uint8ClampedArray([
      128, 128, 128, 255, 250, 250, 250, 255, 10, 10, 10, 255, 255, 0, 0, 0,
    ])
    expect(extractPaletteFromRgba(grayPixels)).toEqual([])

    // Multi-color buffer produces distinct seeds separated in hue
    const colors: Array<[number, number, number, number]> = [
      ...Array.from({ length: 12 }, (): [number, number, number, number] => [40, 110, 220, 255]),
      ...Array.from({ length: 8 }, (): [number, number, number, number] => [225, 105, 80, 255]),
      ...Array.from({ length: 6 }, (): [number, number, number, number] => [55, 175, 115, 255]),
      ...Array.from({ length: 10 }, (): [number, number, number, number] => [245, 245, 245, 255]),
    ]
    const rgba = new Uint8ClampedArray(colors.flat())
    const palette = extractPaletteFromRgba(rgba, 4)
    expect(palette).toHaveLength(3)
    expect(palette[0]!.h).toBeGreaterThan(240)
    expect(palette[0]!.h).toBeLessThan(280)
    expect(formatDynamicSwatchColor(palette[0]!)).toMatch(/^oklch\(0\.56 /)

    // Generated CSS covers :root and .dark tokens without overriding --destructive
    expect(buildDynamicColorCss(null)).toBe("")
    const css = buildDynamicColorCss(palette[0])
    expect(css).toContain(":root {")
    expect(css).toContain(".dark {")
    expect(css).toContain("--foreground: oklch(0.285 ")
    expect(css).toContain("--primary: oklch(0.58 ")
    expect(css).toContain("--primary: oklch(0.78 ")
    expect(css).toContain("--secondary: oklch(0.94 ")
    expect(css).toContain("--secondary-foreground: oklch(0.45 ")
    expect(css).toContain("--accent: oklch(0.93 ")
    expect(css).toContain("--sidebar-primary: oklch(0.58 ")
    expect(css).not.toContain("--destructive")

    // Store actions default off, clamp indices, and clear palette when background is removed/reset
    const memory = new Map<string, string>()
    const store = appearanceStore.create({
      local: {
        getItem: async (k) => memory.get(k) ?? null,
        setItem: async (k, v) => {
          memory.set(k, v)
        },
        removeItem: async (k) => {
          memory.delete(k)
        },
      },
      secure: {
        getItem: async () => null,
        setItem: async () => {},
        removeItem: async () => {},
      },
      blobs: createMemoryBlobStorage(),
    })
    expect(store.source.getSnapshot().dynamicColorEnabled).toBe(false)
    store.actions.setBackgroundImage("data:image/png;base64,AAA")
    store.actions.setBackgroundPalette(palette, 99)
    expect(store.source.getSnapshot().backgroundPalette).toHaveLength(3)
    expect(store.source.getSnapshot().backgroundSeedIndex).toBe(2)

    store.actions.setDynamicColorEnabled(true)
    store.actions.setBackgroundSeedIndex(1)
    expect(store.source.getSnapshot().dynamicColorEnabled).toBe(true)
    expect(store.source.getSnapshot().dynamicColorSource).toBe("background")
    expect(store.source.getSnapshot().backgroundSeedIndex).toBe(1)

    const customSeed = parseHexToDynamicColorSeed("#EC4899")
    expect(customSeed).not.toBeNull()
    store.actions.setCustomDynamicColor("#EC4899")
    expect(store.source.getSnapshot().customDynamicColor).toBe("#ec4899")
    expect(store.source.getSnapshot().dynamicColorSource).toBe("custom")
    expect(store.source.getSnapshot().dynamicColorEnabled).toBe(true)

    store.actions.setBackgroundImage("")
    expect(store.source.getSnapshot().backgroundPalette).toEqual([])
    expect(store.source.getSnapshot().backgroundSeedIndex).toBe(0)
    // Removing background preserves custom dynamic color selection
    expect(store.source.getSnapshot().customDynamicColor).toBe("#ec4899")
    expect(store.source.getSnapshot().dynamicColorSource).toBe("custom")

    store.actions.setBackgroundPalette(palette, 0)
    store.actions.resetBackground()
    expect(store.source.getSnapshot().dynamicColorEnabled).toBe(true)
    expect(store.source.getSnapshot().dynamicColorSource).toBe("custom")
    expect(store.source.getSnapshot().customDynamicColor).toBe("#ec4899")
    expect(store.source.getSnapshot().backgroundPalette).toEqual([])

    store.actions.setBackgroundPalette(palette, 1)
    store.actions.setBackgroundSeedIndex(1)
    store.actions.resetBackground()
    expect(store.source.getSnapshot().dynamicColorEnabled).toBe(false)
    expect(store.source.getSnapshot().dynamicColorSource).toBe("background")
    expect(store.source.getSnapshot().customDynamicColor).toBe("#ec4899")
    expect(store.source.getSnapshot().backgroundPalette).toEqual([])
    store.dispose()

    // Legacy v1 persisted appearance payloads without dynamic color fields migrate safely
    const legacyMemory = new Map<string, string>([
      [
        "appearance",
        JSON.stringify({
          version: 1,
          state: {
            backgroundImage: "data:image/png;base64,OLD",
            backgroundStyle: "blur-overlay",
            backgroundOverlayOpacity: 60,
            backgroundBlurAmount: 18,
            cardStyle: "glass",
            cardOpacity: 80,
            sidebarWidth: 288,
            pullRefreshMode: "default",
            pullRefreshImage: "",
          },
        }),
      ],
    ])
    const migratedStore = appearanceStore.create({
      local: {
        getItem: async (k) => legacyMemory.get(k) ?? null,
        setItem: async (k, v) => {
          legacyMemory.set(k, v)
        },
        removeItem: async (k) => {
          legacyMemory.delete(k)
        },
      },
      secure: {
        getItem: async () => null,
        setItem: async () => {},
        removeItem: async () => {},
      },
      blobs: createMemoryBlobStorage(),
    })
    await vi.waitFor(() => expect(migratedStore.hydrated.getSnapshot()).toBe(true))
    expect(migratedStore.source.getSnapshot()).toMatchObject({
      backgroundImage: "data:image/png;base64,OLD",
      cardStyle: "glass",
      dynamicColorEnabled: false,
      dynamicColorSource: "background",
      customDynamicColor: "",
      backgroundPalette: [],
      backgroundSeedIndex: 0,
    })
    migratedStore.dispose()
  })

  it("renders shell.dock, publishes combined bottom chrome insets, and hides dock in fullscreen", async () => {
    const dom = mountShellDom()
    activeUnmount = dom.unmount

    const originalResizeObserver = globalThis.ResizeObserver
    const observerCallbacks: Array<() => void> = []
    globalThis.ResizeObserver = class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observerCallbacks.push(() => callback([], this as unknown as ResizeObserver))
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    try {
      registerNativeHostBridge({
        platform: "harmony",
        isNative: true,
        capabilities: {
          ...WEB_HOST_BRIDGE.capabilities,
          describe: async () => ({
            capabilities: [{ id: "native.immersive-material", version: 1, methods: [] }],
          }),
        },
      })
      const dockPlugin = definePlugin({
        manifest: {
          id: "demo.dock",
          name: "Dock Demo",
          nativeCapabilities: ["native.immersive-material@1"],
          version: "1.0.0",
          apiVersion: PLUGIN_API_VERSION,
          kind: "feature",
          entry: "index.js",
          inject: ["ui", "slots"],
        },
        inject: ["ui", "slots"] as const,
        apply(ctx) {
          ctx.ui.registerTheme({
            id: "native",
            name: "Native",
            css: ":root { --radius: 1rem; }",
            nativeAppearance: { chrome: ({ kind }) => <div data-test-native={kind} /> },
          })
          ctx.ui.registerPage({ id: "home", title: "Home", route: "dock-home" }, () => (
            <div>DOCK_HOME</div>
          ))
          ctx.ui.registerPage(
            { id: "full", title: "Full", route: "dock-full", fullscreen: true },
            () => <div>DOCK_FULL</div>
          )
          ctx.ui.registerNavigation({
            id: "home-nav",
            group: "main",
            page: "home",
            title: "Home",
            icon: () => <span />,
            primary: true,
          })
          ctx.slots.inject("shell.dock", () =>
            ctx.slots.register({ id: "player-dock", slot: "shell.dock" }, () => (
              <div data-test-dock-bar="">PLAYER_DOCK</div>
            ))
          )
        },
      })

      const host = new PluginHost(
        {
          appVersion: "1.0.0",
          appBuild: "test-dock",
          composition: {
            version: 1,
            id: "test.dock",
            optionalNativeCapabilities: { harmony: ["native.immersive-material@1"] },
            defaults: {
              shell: `${SHELL_PLUGIN_ID}:default`,
              landing: "dock-home",
            },
            plugins: [
              { id: "orahako.runtime.storage", protected: true },
              { id: "orahako.runtime.appearance", protected: true },
              { id: "orahako.runtime.slots", protected: true },
              { id: "orahako.runtime.ui", protected: true },
              { id: "orahako.runtime.i18n", protected: true },
              { id: "orahako.runtime.router", protected: true },
              { id: "orahako.runtime.navigation", protected: true },
              { id: "orahako.runtime.native", protected: true },
              { id: SHELL_PLUGIN_ID, protected: true },
              { id: "orahako.theme.default", protected: true },
              { id: "demo.dock" },
            ],
          },
          plugins: [
            storageRuntimePlugin,
            appearanceRuntimePlugin,
            slotRegistryPlugin,
            uiRegistryPlugin,
            i18nRegistryPlugin,
            routerRuntimePlugin,
            navigationRuntimePlugin,
            nativeRuntimePlugin,
            uiShellPlugin,
            themeDefaultPlugin,
            dockPlugin,
          ],
        },
        { platformModules: {} }
      )
      await host.bootstrap()
      const router = host.runtime.context.get("router") as PluginRouter

      await dom.render(<OrahakoApp host={host} />)
      const dockEl = dom.container.findByAttr("data-shell-dock")
      const navEl = dom.container.findByAttr("data-shell-bottom-nav")
      expect(dockEl).toBeTruthy()
      expect(dockEl?.textContent).toContain("PLAYER_DOCK")
      expect(navEl).toBeTruthy()

      await act(async () => {
        host.preferences.setActiveTheme("demo.dock:native")
      })
      expect(navEl?.findByAttr("data-test-native", "tabs")).toBeTruthy()
      expect(navEl?.findByAttr("data-shell-bottom-scrim")).toBeUndefined()

      // Simulate measured border-box heights for both mobile nav (64px) and dock (72px).
      ;(
        navEl as unknown as { getBoundingClientRect: () => { height: number } }
      ).getBoundingClientRect = () => ({ height: 64 })
      ;(
        dockEl as unknown as { getBoundingClientRect: () => { height: number } }
      ).getBoundingClientRect = () => ({ height: 72 })
      await act(async () => {
        for (const trigger of observerCallbacks) trigger()
      })

      const rootStyle = document.documentElement.style
      expect(rootStyle.getPropertyValue("--mobile-bottom-nav-height")).toBe("64px")
      expect(rootStyle.getPropertyValue("--shell-dock-height")).toBe("72px")
      expect(rootStyle.getPropertyValue("--shell-bottom-inset")).toBe("136px")

      await act(async () => {
        host.preferences.setActiveTheme("")
      })
      expect(navEl?.findByAttr("data-test-native")).toBeUndefined()
      expect(navEl?.findByAttr("data-shell-bottom-scrim")).toBeTruthy()

      // Desktop viewport: mobile nav is hidden (height 0), only dock contributes.
      ;(
        navEl as unknown as { getBoundingClientRect: () => { height: number } }
      ).getBoundingClientRect = () => ({ height: 0 })
      await act(async () => {
        for (const trigger of observerCallbacks) trigger()
      })
      expect(rootStyle.getPropertyValue("--mobile-bottom-nav-height")).toBe("")
      expect(rootStyle.getPropertyValue("--shell-dock-height")).toBe("72px")
      expect(rootStyle.getPropertyValue("--shell-bottom-inset")).toBe("72px")

      // Fullscreen route hides dock and clears all bottom chrome CSS variables.
      await act(async () => {
        router.push({ pluginId: "demo.dock", pageId: "full" })
      })
      expect(dom.container.findByAttr("data-shell-dock")).toBeUndefined()
      expect(rootStyle.getPropertyValue("--mobile-bottom-nav-height")).toBe("")
      expect(rootStyle.getPropertyValue("--shell-dock-height")).toBe("")
      expect(rootStyle.getPropertyValue("--shell-bottom-inset")).toBe("")

      activeUnmount = undefined
      await dom.unmount()
      await host.dispose()
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
      registerNativeHostBridge(null)
    }
  })

  it("resolves custom navigationGroups title and order in desktop sidebar", () => {
    const customDict = defineDictionary({
      zh: { title: "今日校园" },
      en: { title: "CPDaily" },
    })
    const icon = (() => null) as unknown as (typeof manifest)["icon"] & (() => null)
    const pages = [
      { id: "home", pluginId: "demo.main", title: "首页", component: () => null, generation: 1 },
      {
        id: "attendance",
        pluginId: "demo.cpdaily",
        title: "查寝签到",
        component: () => null,
        generation: 1,
      },
      { id: "tool", pluginId: "demo.extras", title: "工具", component: () => null, generation: 1 },
    ]
    const appNav = [
      { id: "home", pluginId: "demo.main", page: "home", group: "main", icon },
      { id: "tool", pluginId: "demo.extras", page: "tool", group: "extras", icon },
      { id: "attendance", pluginId: "demo.cpdaily", page: "attendance", group: "cpdaily", icon },
    ]
    const navigationGroups = [
      {
        id: "cpdaily",
        pluginId: "demo.cpdaily.provider",
        title: "今日校园",
        titleKey: "title",
        dictionary: customDict,
        order: 5,
      },
    ]

    const zhResult = buildSidebarGroups({
      appNav,
      navigationGroups,
      pages,
      activePage: pages[0],
      locale: "zh",
      groupLabel: (g) => g,
      i18n: { translate: (_pluginId, key) => key },
      formatHref: (href) => href,
      pushTarget: () => {},
    })

    expect(zhResult.mainGroups.map((g) => ({ group: g.group, label: g.label }))).toEqual([
      { group: "main", label: "main" },
      { group: "cpdaily", label: "今日校园" },
      { group: "extras", label: "extras" },
    ])

    const enResult = buildSidebarGroups({
      appNav,
      navigationGroups,
      pages,
      activePage: pages[0],
      locale: "en",
      groupLabel: (g) => g,
      i18n: { translate: (_pluginId, key) => key },
      formatHref: (href) => href,
      pushTarget: () => {},
    })

    expect(enResult.mainGroups.map((g) => ({ group: g.group, label: g.label }))).toEqual([
      { group: "main", label: "main" },
      { group: "cpdaily", label: "CPDaily" },
      { group: "extras", label: "extras" },
    ])
  })
})

describe("OrahakoBrandMark", () => {
  it("renders Shixi's default warm palette by default and switches to --primary when themed", () => {
    const defaultHtml = renderToStaticMarkup(<OrahakoBrandMark />)
    const defaultSvgTag = defaultHtml.split(">")[0] ?? ""
    expect(defaultSvgTag).not.toContain("data-brand-themed")
    expect(defaultHtml).toContain("fill:var(--brand-face)")
    expect(defaultHtml).toContain("fill:var(--brand-eye)")

    const lightDefaultBlock =
      defaultHtml.split(":where(.orahako-brand-svg) {")[1]?.split("}")[0] ?? ""
    expect(lightDefaultBlock).toContain("--brand-hair: oklch(")
    expect(lightDefaultBlock).toContain("--brand-accent: oklch(")
    expect(lightDefaultBlock).not.toContain("var(--primary)")

    const darkDefaultBlock =
      defaultHtml.split(":where(.dark .orahako-brand-svg) {")[1]?.split("}")[0] ?? ""
    expect(darkDefaultBlock).toContain("--brand-hair: oklch(")
    expect(darkDefaultBlock).toContain("--brand-face:")
    expect(darkDefaultBlock).toContain("--brand-eye:")
    expect(darkDefaultBlock).not.toContain("var(--primary)")
    expect(darkDefaultBlock).not.toContain("var(--card")
    expect(darkDefaultBlock).not.toContain("var(--foreground")
    expect(darkDefaultBlock).not.toContain("var(--sidebar")

    const themedHtml = renderToStaticMarkup(<OrahakoBrandMark themed />)
    const themedSvgTag = themedHtml.split(">")[0] ?? ""
    expect(themedSvgTag).toContain('data-brand-themed="true"')

    const lightThemedBlock =
      themedHtml
        .split(':where(.orahako-brand-svg[data-brand-themed="true"]) {')[1]
        ?.split("}")[0] ?? ""
    expect(lightThemedBlock).toContain("var(--primary)")

    const darkThemedBlock =
      themedHtml
        .split(':where(.dark .orahako-brand-svg[data-brand-themed="true"]) {')[1]
        ?.split("}")[0] ?? ""
    expect(darkThemedBlock).toContain("--brand-face:")
    expect(darkThemedBlock).toContain("--brand-eye:")
    expect(darkThemedBlock).toContain("--brand-streak:")
    expect(darkThemedBlock).toContain("--brand-star:")
    expect(darkThemedBlock).toContain("--brand-ear-outer:")
    expect(darkThemedBlock).toContain("--brand-ear-mid:")
    expect(darkThemedBlock).toContain("--brand-ear-light:")
    expect(darkThemedBlock).not.toContain("var(--card")
    expect(darkThemedBlock).not.toContain("var(--foreground")
    expect(darkThemedBlock).not.toContain("var(--sidebar")
  })
})
