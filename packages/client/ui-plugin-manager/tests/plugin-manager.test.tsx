import { zipSync } from "fflate"
import { act, type ReactElement } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { toast } from "sonner"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  if (!g.window) {
    g.window = {}
  }
  if (!g.document) {
    const stubHead = { appendChild() {} }
    g.document = {
      head: stubHead,
      getElementsByTagName: () => [stubHead],
      createElement: () => ({ appendChild() {}, setAttribute() {}, style: {} }),
      createTextNode: () => ({}),
    }
  }
})
import * as SdkNamespace from "@orahako/sdk"
import {
  createObservableSource,
  definePlugin,
  PLUGIN_API_VERSION,
  type MarketplaceIndex,
  type MarketplacePlugin,
  type PluginManagerState,
  type PluginManifest,
  type PluginUIServiceSnapshot,
} from "@orahako/sdk"
import { createMemoryPackageBackend, PluginHost, PluginPackageStore } from "@orahako/kernel"
import { i18nRegistryPlugin } from "@orahako/runtime-i18n"
import { routerRuntimePlugin } from "@orahako/runtime-router"
import { ContributionOutlet, slotRegistryPlugin } from "@orahako/runtime-slots"
import { storageRuntimePlugin } from "@orahako/runtime-storage"
import { uiRegistryPlugin } from "@orahako/runtime-ui"
import { DialogScopeProvider } from "@orahako/ui-primitives"
import {
  groupByPluginCategory,
  pluginCategory,
  pluginManagerPlugin,
  pluginsDictionary,
  resolveCategoryIconName,
  resolveCategoryLabel,
  resolvePluginCategories,
  type PluginManagerPreferencesStoreInstance,
  type PluginsPageInject,
} from "../src/index"
import { createPluginManagerController } from "../src/controller"
import { PluginDetailContent } from "../src/detail-page"
import { renderPluginAppearanceAction, type AppearanceActionContext } from "../src/shared"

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

  get options(): MiniDomNode[] {
    return this.childNodes.filter((child) => child.tagName === "OPTION")
  }

  get children(): MiniDomNode[] {
    return this.childNodes.filter((child) => child.nodeType === 1)
  }

  get nextSibling(): MiniDomNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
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
    const idx = this.childNodes.indexOf(before)
    child.parentNode = this
    if (idx >= 0) this.childNodes.splice(idx, 0, child)
    else this.childNodes.push(child)
    return child
  }

  removeChild(child: MiniDomNode): MiniDomNode {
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

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  addEventListener(): void {}
  removeEventListener(): void {}
  focus(): void {}
  dispatchEvent(): boolean {
    return true
  }
  remove(): void {
    this.parentNode?.removeChild(this)
  }
  contains(target: unknown): boolean {
    if (target === this) return true
    return this.childNodes.some((child) => child.contains(target))
  }
  insertAdjacentElement(position: string, element: MiniDomNode): MiniDomNode {
    if (position === "afterbegin") {
      return this.insertBefore(element, this.childNodes[0] ?? null)
    }
    return this.appendChild(element)
  }
  querySelector(): null {
    return null
  }
  querySelectorAll(): MiniDomNode[] {
    return []
  }
  findAll(predicate: (node: MiniDomNode) => boolean): MiniDomNode[] {
    const matches: MiniDomNode[] = []
    const visit = (node: MiniDomNode) => {
      if (predicate(node)) matches.push(node)
      for (const child of node.childNodes) {
        visit(child)
      }
    }
    visit(this)
    return matches
  }
  closest(): null {
    return null
  }
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }
  }

  set textContent(value: string) {
    this.childNodes.length = 0
    this.rawText = String(value)
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ""
    if (this.nodeType === 8) return ""
    if (this.childNodes.length === 0) return this.rawText
    return this.childNodes.map((c) => c.textContent).join("")
  }
}

function mountDom(options?: { readonly mobile?: boolean }) {
  const isMobileViewport = options?.mobile ?? false
  const globals = globalThis as Record<string, unknown>
  const prevWin = globals.window
  const prevDoc = globals.document
  const prevAct = globals.IS_REACT_ACT_ENVIRONMENT
  const prevForm = globals.HTMLFormElement
  const prevSelect = globals.HTMLSelectElement
  const prevDocFrag = globals.DocumentFragment
  const prevElem = globals.HTMLElement
  const prevGlobalElement = globals.Element
  const prevGetComputedStyle = globals.getComputedStyle
  const prevRaf = globals.requestAnimationFrame
  const prevCancelRaf = globals.cancelAnimationFrame
  const prevNodeFilter = globals.NodeFilter
  const prevMutationObserver = globals.MutationObserver

  class MockHTMLSelectElement extends MiniDomNode {
    private selectValue = ""
    get value(): string {
      return this.selectValue
    }
    set value(next: string) {
      this.selectValue = next
    }
  }

  const getComputedStyleStub = () => ({ animationName: "none" })
  const rafStub = (cb: () => void) => {
    cb()
    return 1
  }
  const cancelRafStub = () => {}
  const fakeWin = {
    event: undefined,
    HTMLIFrameElement: class {},
    HTMLFormElement: class {},
    HTMLSelectElement: MockHTMLSelectElement,
    HTMLElement: MiniDomNode,
    getComputedStyle: getComputedStyleStub,
    requestAnimationFrame: rafStub,
    cancelAnimationFrame: cancelRafStub,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: isMobileViewport,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    confirm: vi.fn(() => true),
    location: { reload: vi.fn() },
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
    createDocumentFragment() {
      return new MockDocumentFragment()
    },
    createTreeWalker() {
      return { nextNode: () => null }
    },
    body: new MiniDomNode(1, "BODY"),
  })
  docWithFactories.body.ownerDocument = docWithFactories

  class MockDocumentFragment extends MiniDomNode {
    constructor() {
      super(11, "#document-fragment")
      this.ownerDocument = docWithFactories
    }
  }

  globals.IS_REACT_ACT_ENVIRONMENT = true
  globals.window = fakeWin
  globals.document = docWithFactories
  globals.HTMLFormElement = fakeWin.HTMLFormElement
  globals.HTMLSelectElement = fakeWin.HTMLSelectElement
  globals.DocumentFragment = MockDocumentFragment
  globals.HTMLElement = MiniDomNode
  globals.Element = MiniDomNode
  globals.getComputedStyle = getComputedStyleStub
  globals.requestAnimationFrame = rafStub
  globals.cancelAnimationFrame = cancelRafStub
  globals.NodeFilter = { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 }
  globals.MutationObserver = class MockMutationObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }

  const container = docWithFactories.createElement("div")
  const root = createRoot(container as never)

  return {
    container,
    fakeWin,
    async render(node: React.ReactNode) {
      await act(async () => {
        root.render(node)
      })
    },
    async unmount() {
      await act(async () => {
        root.unmount()
      })
      globals.window = prevWin
      globals.document = prevDoc
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct
      globals.HTMLFormElement = prevForm
      globals.HTMLSelectElement = prevSelect
      globals.DocumentFragment = prevDocFrag
      globals.HTMLElement = prevElem
      globals.Element = prevGlobalElement
      globals.getComputedStyle = prevGetComputedStyle
      globals.requestAnimationFrame = prevRaf
      globals.cancelAnimationFrame = prevCancelRaf
      globals.NodeFilter = prevNodeFilter
      globals.MutationObserver = prevMutationObserver
    },
  }
}

function findReactProps(node: MiniDomNode): Record<string, unknown> {
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("__reactProps$") && typeof value === "object" && value !== null) {
      return value as Record<string, unknown>
    }
  }
  return {}
}

function findButton(container: MiniDomNode, label: string): MiniDomNode | undefined {
  return container
    .findAll((node) => node.tagName === "BUTTON")
    .find((node) => node.textContent.trim() === label)
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

describe("@orahako/ui-plugin-manager", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("classifies and groups plugins by kind and category in canonical order", () => {
    expect(pluginCategory({ kind: "provider" })).toBe("provider")
    expect(pluginCategory({ kind: "runtime" })).toBe("system")
    expect(pluginCategory({ kind: "shell" })).toBe("appearance")
    expect(pluginCategory({ kind: "feature", required: true })).toBe("system")
    expect(pluginCategory({ kind: "theme" })).toBe("appearance")
    expect(pluginCategory({ kind: "feature", categories: ["campus"] })).toBe("campus")
    expect(pluginCategory({ kind: "feature", categories: ["toybox"] })).toBe("toybox")
    expect(pluginCategory({ kind: "feature", categories: ["academic"] })).toBe("academic")
    expect(pluginCategory({ kind: "feature" })).toBe("general")

    const grouped = groupByPluginCategory([
      { id: "p", kind: "provider" as const },
      { id: "g", kind: "feature" as const },
      { id: "a", kind: "feature" as const, categories: ["academic"] },
      { id: "c", kind: "feature" as const, categories: ["campus"] },
      { id: "s", kind: "shell" as const },
      { id: "t", kind: "theme" as const },
    ])
    expect(grouped.map((g) => g.id)).toEqual([
      "appearance",
      "campus",
      "academic",
      "general",
      "provider",
    ])

    const serverCategories = [
      { id: "redshitone", labels: { zh: "赤石科技", en: "Redshitone Tech" }, icon: "zap" },
      { id: "campus", labels: { zh: "校园生活", en: "Campus Life" }, icon: "compass" },
    ]
    const resolved = resolvePluginCategories(serverCategories)
    expect(pluginCategory({ kind: "feature", categories: ["redshitone"] }, resolved)).toBe(
      "redshitone"
    )
    expect(
      pluginCategory({ kind: "feature", categories: ["campus", "redshitone"] }, resolved)
    ).toBe("redshitone")
    expect(resolveCategoryLabel("redshitone", "zh", resolved)).toBe("赤石科技")
    expect(resolveCategoryLabel("redshitone", "en", resolved)).toBe("Redshitone Tech")
    expect(resolveCategoryIconName("redshitone", resolved)).toBe("zap")
    expect(
      groupByPluginCategory(
        [
          { id: "c", kind: "feature" as const, categories: ["campus"] },
          { id: "r", kind: "feature" as const, categories: ["redshitone"] },
        ],
        resolved
      ).map((g) => g.id)
    ).toEqual(["redshitone", "campus"])
  })

  it("registers plugins page & navigation, renders installed/shells/market/bundles, and supports sideload & uninstall", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const extZipV1 = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.toy",
          name: "Community Toy",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          categories: ["toybox"],
          entry: "index.js",
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const themeZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.theme",
          name: "Mint Theme",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          categories: ["theme"],
          entry: "index.js",
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const themeHash = await sha256Hex(themeZip)

    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-11-18T00:00:00Z",
      plugins: [
        {
          id: "campus.provider",
          name: "Campus Provider",
          summary: "Initialization-only school provider",
          author: "orahako",
          trust: "verified",
          categories: ["provider"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/campus-provider.zip",
              sha256: "c".repeat(64),
              size: 100,
              publishedAt: "2026-11-18T00:00:00Z",
            },
          ],
        },
        {
          id: "community.toy",
          name: "Community Toy",
          summary: "Fun campus toy",
          author: "orahako",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "9.0.0",
              apiVersion: 2, // ignored legacy v2
              platforms: ["web", "android"],
              zipUrl: "/v2/toy.zip",
              sha256: "a".repeat(64),
              size: 100,
              publishedAt: "2026-01-01T00:00:00Z",
            },
            {
              version: "1.5.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "/v1/toy-1.5.0.zip",
              sha256: "b".repeat(64),
              size: 200,
              publishedAt: "2026-11-18T00:00:00Z",
            },
          ],
        },
        {
          id: "community.theme",
          name: "Mint Theme",
          summary: "Fresh mint palette",
          author: "orahako",
          trust: "verified",
          categories: ["theme"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/mint-1.0.0.zip",
              sha256: themeHash,
              size: 150,
              publishedAt: "2026-11-18T00:00:00Z",
            },
          ],
        },
      ],
      bundles: [
        {
          id: "ysu-starter",
          name: "燕大推荐扩展包",
          schoolId: "ysu",
          pluginIds: ["community.toy", "community.theme"],
        },
      ],
    }

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === "https://market.example.com/v1/mint-1.0.0.zip") {
        return new Response(themeZip, { status: 200 })
      }
      return new Response(JSON.stringify(marketIndex), { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const shellA = definePlugin({
      manifest: {
        id: "orahako.shell",
        name: "Default Shell",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "shell",
        required: true,
        entry: "index.js",
        inject: ["ui"],
      },
      inject: ["ui"] as const,
      apply(ctx) {
        ctx.ui.registerShell({ id: "default", name: "酸橙盒默认" }, (props) => props.children)
        ctx.ui.registerShell({ id: "compact", name: "紧凑界面" }, (props) => props.children)
      },
    })

    const shellB = definePlugin({
      manifest: {
        id: "demo.shell",
        name: "Demo Shell",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "shell",
        required: true,
        entry: "index.js",
        inject: ["ui"],
      },
      inject: ["ui"] as const,
      apply(ctx) {
        ctx.ui.registerShell({ id: "alt", name: "演示界面" }, (props) => props.children)
      },
    })

    const optionalFeature = definePlugin({
      manifest: {
        id: "demo.grades",
        name: "成绩查询",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
      },
      apply() {},
    })

    const requiredFeature = definePlugin({
      manifest: {
        id: "demo.required",
        name: "必需插件",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        required: true,
      },
      apply() {},
    })

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b1",
        composition: {
          id: "test.pm",
          version: 1,
          defaults: { shell: "demo.shell:alt" },
          market: { indexUrl: "https://default-market.example.org/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: shellA.manifest.id, protected: true },
            { id: shellB.manifest.id, protected: true },
            { id: optionalFeature.manifest.id },
            { id: requiredFeature.manifest.id },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          shellA,
          shellB,
          optionalFeature,
          requiredFeature,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )
    const readPageEnvironment = () => {
      const page = host.ui?.findPage("orahako.plugin-manager", "plugins")
      if (!page) throw new Error("Plugin manager page is not registered")
      return (page.inject!() as PluginsPageInject).hooks.environment
    }

    try {
      await host.bootstrap()

      // The page must register before any optional domain environment is set.
      await vi.waitFor(() => {
        expect(readPageEnvironment().getSnapshot()).toEqual({ scopeId: null })
      })

      const pluginManager = host.runtime.context.get("pluginManager")!
      pluginManager.setEnvironment!({
        scopeId: "ysu",
        supportedPlugins: ["demo.grades"],
      })
      await vi.waitFor(() => {
        expect(readPageEnvironment().getSnapshot()).toEqual({
          scopeId: "ysu",
          supportedPlugins: ["demo.grades"],
        })
      })

      // Sideload external v1.0.0 toy plugin via packageRuntime!
      const pkgRuntime = host.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(extZipV1)

      const pageEntry = host.ui?.findPage("orahako.plugin-manager", "plugins")
      const navEntry = host.ui?.findNavigation("plugins")
      expect(pageEntry).toMatchObject({
        id: "plugins",
        route: "plugins",
        titleKey: "title",
        requiresProvider: false,
        parent: "me",
      })
      expect(navEntry).toMatchObject({
        id: "plugins",
        titleKey: "title",
        page: "plugins",
        group: "account",
      })

      const pageInject = pageEntry!.inject!() as PluginsPageInject
      const initialEnvironment = pageInject.hooks.environment.getSnapshot()
      expect(initialEnvironment).toEqual({
        scopeId: "ysu",
        supportedPlugins: ["demo.grades"],
      })
      // Reading a snapshot must not mutate or recreate the environment snapshot.
      expect(pageInject.hooks.environment.getSnapshot()).toBe(initialEnvironment)

      pluginManager.setEnvironment!({
        scopeId: "ysu",
        supportedPlugins: ["demo.grades", "demo.extra"],
      })
      const updatedEnvironment = pageInject.hooks.environment.getSnapshot()
      expect(updatedEnvironment).toEqual({
        scopeId: "ysu",
        supportedPlugins: ["demo.grades", "demo.extra"],
      })
      expect(pageInject.hooks.environment.getSnapshot()).toBe(updatedEnvironment)

      // Static SSR check: system plugins and the market stay out of the default page,
      // while shell plugins remain visible under appearance.
      const preferences = pageEntry!.store as PluginManagerPreferencesStoreInstance
      let staticHtml = renderToStaticMarkup(
        <ContributionOutlet entry={pageEntry!} slots={host.slots} i18n={host.i18n} />
      )
      expect(staticHtml).toContain("已安装插件")
      expect(staticHtml).toContain("Default Shell")
      expect(staticHtml).toContain("Demo Shell")
      expect(staticHtml).not.toContain("必需插件")
      expect(staticHtml).not.toContain("插件更新检查")

      preferences.actions.setShowSystemPlugins(true)
      host.preferences.setCustomMarketUrl("https://market.example.com/custom.json")
      host.preferences.setMarketEnabled(true)
      host.runtime.context
        .get("router")!
        .replace({ route: "plugins", params: { tab: "installed" } })
      staticHtml = renderToStaticMarkup(
        <ContributionOutlet entry={pageEntry!} slots={host.slots} i18n={host.i18n} />
      )
      // `required` in a manifest does not self-grant protection; only composition policy does.
      expect(staticHtml).toContain('aria-label="启用或停用 必需插件"')
      expect(staticHtml).toContain("插件更新检查")

      // Interactive mount loads installed packages, market v1 releases, update badge, and school bundle
      const dom = mountDom()
      await dom.render(
        <ContributionOutlet entry={pageEntry!} slots={host.slots} i18n={host.i18n} />
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(dom.container.textContent).toContain("Community Toy")
      expect(dom.container.textContent).toContain("卸载")
      expect(dom.container.textContent).toContain("更新全部（1）")
      const updateItem = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-update-item") === "community.toy"
      )[0]
      expect(updateItem?.textContent).toContain("Community Toy")
      expect(updateItem?.textContent).toContain("v1.0.0 → v1.5.0")
      expect(updateItem?.textContent).toContain("更新")
      expect(fetchMock).toHaveBeenCalledWith("https://market.example.com/custom.json", {
        cache: "no-store",
      })

      const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
        expect(node).toBeDefined()
        await act(async () => {
          const props = findReactProps(node!)
          const onClick = props.onClick as (() => void) | undefined
          const onMouseDown = props.onMouseDown as
            | ((event: {
                button: number
                ctrlKey: boolean
                defaultPrevented: boolean
                preventDefault: () => void
                currentTarget: { focus: () => void }
              }) => void)
            | undefined
          const onFocus = props.onFocus as
            ((event: { target: MiniDomNode; currentTarget: MiniDomNode }) => void) | undefined
          const onKeyDown = props.onKeyDown as
            | ((event: {
                key: string
                target: MiniDomNode
                currentTarget: MiniDomNode
                defaultPrevented: boolean
                preventDefault: () => void
              }) => void)
            | undefined
          onMouseDown?.({
            button: 0,
            ctrlKey: false,
            defaultPrevented: false,
            preventDefault() {},
            currentTarget: { focus() {} },
          })
          onFocus?.({ target: node!, currentTarget: node! })
          onKeyDown?.({
            key: "Enter",
            target: node!,
            currentTarget: node!,
            defaultPrevented: false,
            preventDefault() {},
          })
          onClick?.()
        })
      }

      // Shell selection happens directly on the shell plugin card.
      const applyDefaultShellBtn = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-apply-shell") === "orahako.shell:default"
      )[0]
      expect(applyDefaultShellBtn?.textContent.trim()).toBe("使用此界面")
      await clickNode(applyDefaultShellBtn)
      expect(host.preferences.getActiveShell()).toBe("orahako.shell:default")

      const applyAltShellBtn = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-apply-shell") === "demo.shell:alt"
      )[0]
      await clickNode(applyAltShellBtn)
      expect(host.preferences.getActiveShell()).toBeUndefined()

      // Switch to the Discover tab to verify bundles and market listings.
      await act(async () => {
        host.runtime.context.get("router")!.replace({ route: "plugins" })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      const marketText = dom.container.textContent
      expect(marketText).toContain("燕大推荐扩展包")
      expect(marketText).toContain("v1.0.0 → v1.5.0")
      expect(marketText).not.toContain("v9.0.0") // v2 release filtered out!
      expect(marketText).toContain("Mint Theme")
      expect(marketText).not.toContain("Campus Provider")

      // Bundles resolve relative ZIPs against the market currently shown on the page.
      await clickNode(findButton(dom.container, "一键开启"))
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
      })
      const fetchedUrls = fetchMock.mock.calls.map((call) => call[0])
      expect(fetchedUrls).toContain("https://market.example.com/v1/mint-1.0.0.zip")
      expect(fetchedUrls).not.toContain("https://default-market.example.org/v1/mint-1.0.0.zip")

      await dom.unmount()
    } finally {
      host.dispose()
    }
  })

  it("keeps failed market checks eligible and records the timestamp only on success", async () => {
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-11-18T00:00:00Z",
      plugins: [],
      bundles: [],
    }
    const fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b1",
        composition: {
          id: "test.pm.refresh",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    try {
      await host.bootstrap()
      const pageEntry = host.ui?.findPage("orahako.plugin-manager", "plugins")
      const preferences = pageEntry!.store as PluginManagerPreferencesStoreInstance
      host.preferences.setMarketEnabled(true)
      host.runtime.context
        .get("router")!
        .replace({ route: "plugins", params: { tab: "installed" } })

      const dom = mountDom()
      await dom.render(
        <ContributionOutlet entry={pageEntry!} slots={host.slots} i18n={host.i18n} />
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // A failed auto check must not suppress the next attempt by recording success.
      expect(preferences.source.getSnapshot().lastUpdateCheck).toBe(0)
      expect(dom.container.textContent).toContain("插件更新检查")

      fetchMock.mockImplementation(
        async () => new Response(JSON.stringify(marketIndex), { status: 200 })
      )
      const checkNow = findButton(dom.container, "检查更新")
      expect(checkNow).toBeDefined()
      await act(async () => {
        const onClick = findReactProps(checkNow!).onClick as (() => void) | undefined
        onClick?.()
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(preferences.source.getSnapshot().lastUpdateCheck).toBeGreaterThan(0)

      await dom.unmount()
    } finally {
      host.dispose()
    }
  })

  it("does not display the offline fallback warning for a valid cached market until a refresh fails", async () => {
    const indexUrl = "https://market.example.com/cached.json"
    const cachedIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-11-26T00:00:00Z",
      plugins: [],
      bundles: [],
    }
    const storageMap = new Map<string, string>([
      [`orahako-plugin-market-cache:${encodeURIComponent(indexUrl)}`, JSON.stringify(cachedIndex)],
    ])
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value)
      },
      removeItem: (key: string) => {
        storageMap.delete(key)
      },
    })
    const fetchMock = vi.fn(async () => new Response("offline", { status: 503 }))
    vi.stubGlobal("fetch", fetchMock)

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b1",
        composition: {
          id: "test.pm.cached",
          version: 1,
          defaults: {},
          market: { indexUrl },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    try {
      await host.bootstrap()
      const pageEntry = host.ui?.findPage("orahako.plugin-manager", "plugins")
      const preferences = pageEntry!.store as PluginManagerPreferencesStoreInstance
      host.preferences.setMarketEnabled(true)
      host.runtime.context
        .get("router")!
        .replace({ route: "plugins", params: { tab: "installed" } })
      preferences.actions.setLastUpdateCheck(Date.now())

      const dom = mountDom()
      await dom.render(
        <ContributionOutlet entry={pageEntry!} slots={host.slots} i18n={host.i18n} />
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(fetchMock).not.toHaveBeenCalled()
      expect(dom.container.textContent).not.toContain("网络不可用，正在显示上次缓存的市场索引。")

      // Switch to Categories tab and trigger manual refresh; failing falls back to cache and shows offline notice.
      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await pageEntry!.pullRefresh!.onRefresh()
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(dom.container.textContent).toContain("网络不可用，正在显示上次缓存的市场索引。")

      await dom.unmount()
    } finally {
      host.dispose()
    }
  })

  it("keeps installing state and refreshes installed packages across page remounts", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#remount-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const slowZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.slow",
          name: "Slow Plugin",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          categories: ["toybox"],
          entry: "index.js",
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const slowHash = await sha256Hex(slowZip)

    // The download is held open so the test controls when it finishes.
    const { promise: downloadGate, resolve: finishDownload } = Promise.withResolvers<void>()
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-11-26T00:00:00Z",
      plugins: [
        {
          id: "community.slow",
          name: "Slow Plugin",
          summary: "Downloads slowly",
          author: "orahako",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/slow-1.0.0.zip",
              sha256: slowHash,
              size: slowZip.byteLength,
              publishedAt: "2026-11-26T00:00:00Z",
            },
          ],
        },
      ],
      bundles: [],
    }
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.endsWith(".zip")) {
        await downloadGate
        return new Response(new Uint8Array(slowZip), { status: 200 })
      }
      return new Response(JSON.stringify(marketIndex), { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-remount",
        composition: {
          id: "test.pm.remount",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      await act(async () => {
        if (!node) return
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }
    const mountPage = async (): Promise<ReturnType<typeof mountDom>> => {
      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      const dom = mountDom()
      await dom.render(<ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      return dom
    }

    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const pkgRuntime = host.runtime.context.get("packageRuntime")!

      const first = await mountPage()
      expect(first.container.textContent).toContain("Slow Plugin")
      expect(findButton(first.container, "安装")?.attributes.has("disabled")).toBe(false)
      await clickNode(findButton(first.container, "安装"))
      // The host and plugin controller both reflect the in-flight install immediately.
      expect(pkgRuntime.installing!.getSnapshot()).toEqual(["community.slow"])
      expect(findButton(first.container, "安装中…")?.attributes.has("disabled")).toBe(true)

      // Leaving the page unmounts the component…
      await first.unmount()
      expect(pkgRuntime.installing!.getSnapshot()).toEqual(["community.slow"])

      // …but the remounted page still shows the exact installing state and stays locked.
      const second = await mountPage()
      expect(findButton(second.container, "安装中…")?.attributes.has("disabled")).toBe(true)

      await act(async () => {
        finishDownload()
        await new Promise((resolve) => setTimeout(resolve, 60))
      })
      await vi.waitFor(() => expect(pkgRuntime.installing!.getSnapshot()).toEqual([]))
      const marketGroup = second.container.findAll((node) =>
        node.attributes.has("data-market-group")
      )[0]!
      await vi.waitFor(() =>
        expect(findButton(marketGroup, "已安装")?.attributes.has("disabled")).toBe(true)
      )
      await second.unmount()
    } finally {
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("shows declared hosts in an install confirmation dialog before downloading", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-hosts-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const seatZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "ysu.library-seat",
          name: "图书馆座位预约",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          entry: "index.js",
          categories: ["campus"],
          hosts: ["seat.ysu.edu.cn"],
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const seatSha = await sha256Hex(seatZip)
    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-01T00:00:00Z",
      plugins: [
        {
          id: "ysu.library-seat",
          name: "图书馆座位预约",
          summary: "燕山大学图书馆座位与研讨间预约",
          author: "orahako",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              hosts: ["seat.ysu.edu.cn"],
              zipUrl: "https://market.example.com/seat.zip",
              sha256: seatSha,
              size: seatZip.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
      ],
    }

    let zipFetches = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === "https://market.example.com/plugins.json") {
          return new Response(JSON.stringify(marketIndex), { status: 200 })
        }
        if (url === "https://market.example.com/seat.zip") {
          zipFetches += 1
          return new Response(seatZip, { status: 200 })
        }
        return new Response("not found", { status: 404 })
      })
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-hosts",
        composition: {
          id: "test.pm.hosts",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      if (!node) throw new Error("expected clickable node")
      await act(async () => {
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // Clicking install opens the confirmation dialog instead of fetching immediately.
      await clickNode(findButton(dom.container, "安装"))
      expect(zipFetches).toBe(0)
      expect(dom.container.textContent).toContain("seat.ysu.edu.cn")

      // Canceling closes the dialog without downloading.
      await clickNode(findButton(dom.container, "取消"))
      expect(zipFetches).toBe(0)
      expect(dom.container.textContent).not.toContain("seat.ysu.edu.cn")

      // Re-open and confirm to perform the installation.
      await clickNode(findButton(dom.container, "安装"))
      expect(dom.container.textContent).toContain("seat.ysu.edu.cn")
      await clickNode(findButton(dom.container, "继续安装"))

      await vi.waitFor(() => expect(zipFetches).toBe(1))
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("opens plugin detail page, discloses missing native capabilities, and installs an older compatible version", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-detail-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const makeZip = (version: string) =>
      zipSync({
        "manifest.json": encoder.encode(
          JSON.stringify({
            id: "ysu.library-seat",
            name: "图书馆座位预约",
            version,
            apiVersion: 1,
            kind: "feature",
            entry: "index.js",
            categories: ["campus"],
            nativeCapabilities: ["native.haptics@1"],
            hosts: ["seat.ysu.edu.cn"],
          })
        ),
        "index.js": encoder.encode("export default { apply() {} }\n"),
      })

    const zipV1 = makeZip("1.0.0")
    const zipV2 = makeZip("2.0.0")
    const shaV1 = await sha256Hex(zipV1)
    const shaV2 = await sha256Hex(zipV2)

    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-01T00:00:00Z",
      plugins: [
        {
          id: "ysu.library-seat",
          name: "图书馆座位预约",
          summary: "燕山大学图书馆座位与研讨间预约",
          author: "orahako",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "2.0.0",
              apiVersion: 1,
              platforms: ["web"],
              nativeCapabilities: ["native.haptics@1"],
              hosts: ["seat.ysu.edu.cn"],
              changelog: "新增研讨间预约",
              zipUrl: "https://market.example.com/seat-2.0.0.zip",
              sha256: shaV2,
              size: zipV2.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              nativeCapabilities: ["native.haptics@1"],
              hosts: ["seat.ysu.edu.cn"],
              changelog: "初始版本",
              zipUrl: "https://market.example.com/seat-1.0.0.zip",
              sha256: shaV1,
              size: zipV1.byteLength,
              publishedAt: "2026-11-20T00:00:00Z",
            },
          ],
        },
      ],
    }

    const fetchedZips: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === "https://market.example.com/plugins.json") {
          return new Response(JSON.stringify(marketIndex), { status: 200 })
        }
        if (url === "https://market.example.com/seat-1.0.0.zip") {
          fetchedZips.push(url)
          return new Response(zipV1, { status: 200 })
        }
        if (url === "https://market.example.com/seat-2.0.0.zip") {
          fetchedZips.push(url)
          return new Response(zipV2, { status: 200 })
        }
        return new Response("not found", { status: 404 })
      })
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-detail",
        composition: {
          id: "test.pm.detail",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      if (!node) throw new Error("expected clickable node")
      await act(async () => {
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }

    const dom = mountDom({ mobile: true })
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)

      const listEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={listEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // Click the plugin body in the marketplace list to navigate to its detail page.
      const detailTrigger = dom.container.findAll(
        (node) => node.attributes.get("data-market-detail") === "ysu.library-seat"
      )[0]
      await clickNode(detailTrigger)

      const router = host.runtime.context.get("router")!
      expect(router.current.getSnapshot().route).toBe("plugin-detail")
      expect(router.current.getSnapshot().params.id).toBe("ysu.library-seat")

      // Render the detail page and verify hosts + both versions are shown.
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      expect(dom.container.textContent).toContain("seat.ysu.edu.cn")
      expect(dom.container.textContent).toContain("v2.0.0")
      expect(dom.container.textContent).toContain("v1.0.0")
      expect(dom.container.textContent).toContain("初始版本")
      expect(dom.container.textContent).toContain("当前平台不支持")
      expect(dom.container.textContent).toContain("相关原生增强将自动降级")
      expect(
        dom.container.findAll((node) =>
          node.attributes.has("data-detail-native-capability-warning")
        )
      ).toHaveLength(1)

      // Install the older v1.0.0 release from the version list.
      const v1Row = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-version") === "1.0.0"
      )[0]!
      await clickNode(findButton(v1Row, "安装"))
      const nativeWarning = dom.container.findAll((node) =>
        node.attributes.has("data-install-native-capability-warning")
      )[0]
      expect(nativeWarning?.textContent).toContain("native.haptics@1")
      expect(nativeWarning?.textContent).toContain("仍可以继续安装")
      expect(findButton(dom.container, "继续安装")?.attributes.has("disabled")).toBe(false)
      await clickNode(findButton(dom.container, "继续安装"))

      await vi.waitFor(() =>
        expect(fetchedZips).toEqual(["https://market.example.com/seat-1.0.0.zip"])
      )

      // Returning from the detail page back to the plugin list preserves the active tab.
      await act(async () => {
        router.replace({ route: "plugins", params: { tab: "categories" } })
      })
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={listEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      const activeContainer = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-active-tab") === "categories"
      )[0]
      expect(activeContainer).toBeDefined()
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-group")).length
      ).toBeGreaterThan(0)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("renders verified shield icon, unreviewed badge/warning, and confirms unreviewed installs", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-trust-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const unreviewedZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "thirdparty.tool",
          name: "第三方工具",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          entry: "index.js",
          categories: ["toybox"],
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const verifiedZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "verified.tool",
          name: "已验证工具",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          entry: "index.js",
          categories: ["campus"],
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const unreviewedSha = await sha256Hex(unreviewedZip)
    const verifiedSha = await sha256Hex(verifiedZip)

    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-01T00:00:00Z",
      plugins: [
        {
          id: "verified.tool",
          name: "已验证工具",
          summary: "由仓库收录验证的插件",
          author: "orahako",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://market.example.com/verified.zip",
              sha256: verifiedSha,
              size: verifiedZip.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
        {
          id: "thirdparty.tool",
          name: "第三方工具",
          summary: "尚未审核的实验插件",
          author: "alice",
          trust: "unreviewed",
          categories: ["toybox"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://market.example.com/unreviewed.zip",
              sha256: unreviewedSha,
              size: unreviewedZip.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
      ],
    }

    let unreviewedFetches = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === "https://market.example.com/plugins.json") {
          return new Response(JSON.stringify(marketIndex), { status: 200 })
        }
        if (url === "https://market.example.com/unreviewed.zip") {
          unreviewedFetches += 1
          return new Response(unreviewedZip, { status: 200 })
        }
        return new Response("not found", { status: 404 })
      })
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-trust",
        composition: {
          id: "test.pm.trust",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      if (!node) throw new Error("expected clickable node")
      await act(async () => {
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)

      const listEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={listEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      // Enter "All plugins" from the Categories directory to inspect both category groups.
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-market-browse-all"))[0]
      )

      // No legacy official/community badges on marketplace cards.
      const marketSection = dom.container.findAll((node) =>
        node.attributes.has("data-market-group")
      )
      expect(marketSection.length).toBe(2)
      expect(dom.container.textContent).not.toContain("社区")

      // Verified plugin stays quiet in the list (trust status is shown on the detail page).
      const verifiedBadges = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-trust") === "verified"
      )
      expect(verifiedBadges).toHaveLength(0)

      // Unreviewed plugin renders warning badge.
      const unreviewedBadge = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-trust") === "unreviewed"
      )[0]
      expect(unreviewedBadge?.textContent).toBe("未审核")

      // Installing an unreviewed plugin with no declared hosts still opens confirmation dialog.
      const toyboxGroup = dom.container.findAll(
        (node) => node.attributes.get("data-market-group") === "toybox"
      )[0]!
      await clickNode(findButton(toyboxGroup, "安装"))
      expect(unreviewedFetches).toBe(0)
      expect(
        dom.container.findAll((node) => node.attributes.has("data-install-unreviewed-warning"))
          .length
      ).toBe(1)
      await clickNode(findButton(dom.container, "继续安装"))
      await vi.waitFor(() => expect(unreviewedFetches).toBe(1))

      // Open verified plugin detail page and verify trust info row.
      const router = host.runtime.context.get("router")!
      router.push({ route: "plugin-detail", params: { id: "verified.tool" } })
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(dom.container.textContent).toContain("已收录验证")

      // Open unreviewed plugin detail page and verify warning banner.
      await act(async () => {
        router.push({ route: "plugin-detail", params: { id: "thirdparty.tool" } })
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(
        dom.container.findAll((node) => node.attributes.has("data-detail-unreviewed-warning"))
          .length
      ).toBe(1)
      expect(dom.container.textContent).toContain("未审核")
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("handles withdrawn plugins in both uninstalled and installed states with replacement navigation", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-withdrawn-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const makeZip = (id: string, name: string) =>
      zipSync({
        "manifest.json": encoder.encode(
          JSON.stringify({
            id,
            name,
            version: "1.0.0",
            apiVersion: 1,
            kind: "feature",
            entry: "index.js",
            categories: ["campus"],
          })
        ),
        "index.js": encoder.encode("export default { apply() {} }\n"),
      })

    const legacyInstalledZip = makeZip("campus.legacy-installed", "旧版已装插件")
    const legacyUninstalledZip = makeZip("campus.legacy-uninstalled", "旧版未装插件")
    const replacementZip = makeZip("campus.next", "新版替代插件")
    const legacyInstalledSha = await sha256Hex(legacyInstalledZip)
    const legacyUninstalledSha = await sha256Hex(legacyUninstalledZip)
    const replacementSha = await sha256Hex(replacementZip)

    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-01T00:00:00Z",
      plugins: [
        {
          id: "campus.legacy-installed",
          name: "旧版已装插件",
          summary: "已被新版替代",
          author: "orahako",
          trust: "verified",
          withdrawn: {
            reason: "请迁移至新版替代插件",
            replacedBy: "campus.next",
          },
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://market.example.com/legacy-installed.zip",
              sha256: legacyInstalledSha,
              size: legacyInstalledZip.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
        {
          id: "campus.legacy-uninstalled",
          name: "旧版未装插件",
          summary: "已停止维护",
          author: "orahako",
          trust: "verified",
          withdrawn: {
            reason: "上游接口已关闭",
            replacedBy: "campus.next",
          },
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://market.example.com/legacy-uninstalled.zip",
              sha256: legacyUninstalledSha,
              size: legacyUninstalledZip.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
        {
          id: "campus.next",
          name: "新版替代插件",
          summary: "全新替代版本",
          author: "orahako",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://market.example.com/next.zip",
              sha256: replacementSha,
              size: replacementZip.byteLength,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        if (String(input) === "https://market.example.com/plugins.json") {
          return new Response(JSON.stringify(marketIndex), { status: 200 })
        }
        return new Response("not found", { status: 404 })
      })
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-withdrawn",
        composition: {
          id: "test.pm.withdrawn",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      if (!node) throw new Error("expected clickable node")
      await act(async () => {
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      // Pre-install one withdrawn plugin to verify installed-state migration notice + uninstall.
      const pkgRuntime = host.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(legacyInstalledZip)
      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins", params: { tab: "installed" } })

      const listEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={listEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // Installed tab shows withdrawn notice, reason, replacement button, and enabled uninstall button.
      const installedNotice = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-withdrawn-notice") === "campus.legacy-installed"
      )[0]
      expect(installedNotice?.textContent).toContain("请迁移至新版替代插件")
      const installedReplacementBtn = installedNotice?.findAll(
        (node) => node.attributes.get("data-plugin-replacement") === "campus.next"
      )[0]
      expect(installedReplacementBtn).toBeDefined()
      expect(findButton(dom.container, "卸载")?.attributes.has("disabled")).toBe(false)

      // Clicking replacement button on desktop opens the replacement plugin in a detail dialog.
      await clickNode(installedReplacementBtn)
      const replacementDialog = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-detail-dialog") === "campus.next"
      )[0]
      expect(replacementDialog).toBeDefined()
      expect(replacementDialog?.textContent).toContain("新版替代插件")

      // Switch to Categories tab and verify uninstalled withdrawn plugin has disabled install button + reason.
      await act(async () => {
        router.replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      const marketNotice = dom.container.findAll(
        (node) =>
          node.attributes.get("data-market-withdrawn-notice") === "campus.legacy-uninstalled"
      )[0]
      expect(marketNotice?.textContent).toContain("上游接口已关闭")

      // A deep link with the market off must preserve its target until the user opts in.
      host.preferences.setMarketEnabled(false)
      router.push({ route: "plugin-detail", params: { id: "campus.legacy-uninstalled" } })
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      expect(dom.container.textContent).toContain("插件市场尚未启用")
      await clickNode(findButton(dom.container, "启用插件市场"))
      await vi.waitFor(() => expect(dom.container.textContent).toContain("已下架"))
      expect(dom.container.textContent).toContain("上游接口已关闭")
      expect(findButton(dom.container, "安装")?.attributes.has("disabled")).toBe(true)

      // Clicking replacement button on detail page navigates to campus.next detail page.
      const detailReplacementBtn = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-replacement") === "campus.next"
      )[0]
      await clickNode(detailReplacementBtn)
      expect(router.current.getSnapshot().params.id).toBe("campus.next")
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(dom.container.textContent).toContain("新版替代插件")
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("supports marketplace search, category chips, empty reset, and bundle detail modal", async () => {
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-03T00:00:00Z",
      plugins: [
        {
          id: "community.mint",
          name: "Mint Theme",
          summary: "Soft mint color palette",
          author: "alice",
          trust: "verified",
          categories: ["theme"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/mint.zip",
              sha256: "a".repeat(64),
              size: 120,
              publishedAt: "2026-12-01T00:00:00Z",
            },
          ],
        },
        {
          id: "campus.bus",
          name: "校园班车",
          summary: "实时查看校车时刻表",
          author: "bob",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "2.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v2/bus.zip",
              sha256: "b".repeat(64),
              size: 160,
              publishedAt: "2026-12-02T00:00:00Z",
            },
            {
              version: "1.3.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1.3/bus.zip",
              sha256: "c".repeat(64),
              size: 150,
              publishedAt: "2026-11-20T00:00:00Z",
            },
            {
              version: "1.2.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1.2/bus.zip",
              sha256: "d".repeat(64),
              size: 140,
              publishedAt: "2026-11-10T00:00:00Z",
            },
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1.0/bus.zip",
              sha256: "e".repeat(64),
              size: 130,
              publishedAt: "2026-11-01T00:00:00Z",
            },
          ],
        },
      ],
      bundles: [
        {
          id: "starter-pack",
          name: "新生推荐组合包",
          schoolId: "*",
          pluginIds: ["community.mint", "campus.bus"],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b1",
        composition: {
          id: "test.pm.market-filters",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom()
    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      expect(node).toBeDefined()
      await act(async () => {
        const props = findReactProps(node!)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        const onFocus = props.onFocus as
          ((event: { target: MiniDomNode; currentTarget: MiniDomNode }) => void) | undefined
        const onKeyDown = props.onKeyDown as
          | ((event: {
              key: string
              target: MiniDomNode
              currentTarget: MiniDomNode
              defaultPrevented: boolean
              preventDefault: () => void
            }) => void)
          | undefined
        const onClick = props.onClick as (() => void) | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        onFocus?.({ target: node!, currentTarget: node! })
        onKeyDown?.({
          key: "Enter",
          target: node!,
          currentTarget: node!,
          defaultPrevented: false,
          preventDefault() {},
        })
        onClick?.()
      })
    }

    try {
      await host.bootstrap()
      host.slots!.declare({ name: "shell.header.actions", kind: "list" })
      host.preferences.setMarketEnabled(true)
      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      const headerActionEntry = host
        .slots!.select("shell.header.actions")
        .find((entry) => entry.id === "plugins-header-actions")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={headerActionEntry} slots={host.slots} i18n={host.i18n} />
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // Discover view shows recommended bundles (full-width when single).
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-bundles")).length
      ).toBe(1)
      const singleBundleCard = dom.container.findAll(
        (node) => node.attributes.get("data-market-bundle") === "starter-pack"
      )[0]
      expect(singleBundleCard?.attributes.get("class")).toContain("w-full")
      expect(singleBundleCard?.attributes.get("class")).not.toContain("max-w-[300px]")

      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // Categories directory shows only category cards + All plugins entry (no inline plugin groups).
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-category-cards")).length
      ).toBe(1)
      expect(dom.container.findAll((node) => node.attributes.has("data-market-group")).length).toBe(
        0
      )

      // Selecting a category card enters that category's second-level list.
      const campusCard = findButton(dom.container, "校园生活 1")
      await clickNode(campusCard)
      expect(
        dom.container.findAll((node) => node.attributes.get("data-market-group") === "campus")
          .length
      ).toBe(1)
      expect(
        dom.container.findAll((node) => node.attributes.get("data-market-group") === "appearance")
          .length
      ).toBe(0)

      // Returning to Categories directory and entering "All plugins" shows both categories.
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-market-category-back"))[0]
      )
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-market-browse-all"))[0]
      )
      expect(dom.container.findAll((node) => node.attributes.has("data-market-group")).length).toBe(
        2
      )

      // Search bar stays collapsed until the header search button is triggered.
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-search")).length
      ).toBe(0)
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-plugin-search-trigger"))[0]
      )

      // Searching filters plugins and shows empty state with reset when nothing matches.
      const searchInput = dom.container.findAll((node) =>
        node.attributes.has("data-market-search")
      )[0]
      expect(searchInput).toBeDefined()
      await act(async () => {
        const onChange = findReactProps(searchInput!).onChange as
          ((event: { target: { value: string } }) => void) | undefined
        onChange?.({ target: { value: "alice" } })
      })
      expect(dom.container.textContent).toContain("Mint Theme")
      expect(dom.container.textContent).not.toContain("校园班车")

      await act(async () => {
        const onChange = findReactProps(searchInput!).onChange as
          ((event: { target: { value: string } }) => void) | undefined
        onChange?.({ target: { value: "does-not-exist" } })
      })
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-empty-filter")).length
      ).toBe(1)
      await clickNode(findButton(dom.container, "重置筛选"))
      expect(dom.container.findAll((node) => node.attributes.has("data-market-group")).length).toBe(
        2
      )

      // Canceling search collapses the search bar again.
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-market-search-cancel"))[0]
      )
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-search")).length
      ).toBe(0)

      // Switch back to Discover to inspect recommended bundle details.
      await act(async () => {
        host.runtime.context.get("router")!.replace({ route: "plugins" })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      // Clicking a bundle opens its detail modal and navigates to included plugin detail on click.
      const bundleTrigger = dom.container.findAll(
        (node) => node.attributes.get("data-market-bundle-detail") === "starter-pack"
      )[0]
      await clickNode(bundleTrigger)
      const bundleModal = dom.container.findAll(
        (node) => node.attributes.get("data-market-bundle-modal") === "starter-pack"
      )[0]
      expect(bundleModal).toBeDefined()
      expect(bundleModal?.textContent).toContain("Mint Theme")
      expect(bundleModal?.textContent).toContain("校园班车")

      const router = host.runtime.context.get("router")!
      const busItem = bundleModal!.findAll(
        (node) => node.attributes.get("data-bundle-plugin-item") === "campus.bus"
      )[0]
      await clickNode(busItem)
      expect(router.current.getSnapshot().route).not.toBe("plugin-detail")
      const detailDialog = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-detail-dialog") === "campus.bus"
      )[0]
      expect(detailDialog).toBeDefined()
      expect(detailDialog?.textContent).toContain("校园班车")
      expect(detailDialog?.textContent).toContain("v2.0.0")
      // Only the latest 3 versions are shown initially; clicking expands all 4.
      expect(
        detailDialog!.findAll((node) => node.attributes.has("data-plugin-version")).length
      ).toBe(3)
      expect(detailDialog?.textContent).not.toContain("v1.0.0")

      const toggleVersionsBtn = detailDialog!.findAll((node) =>
        node.attributes.has("data-plugin-versions-toggle")
      )[0]
      expect(toggleVersionsBtn?.textContent).toContain("查看全部 4 个版本")
      await clickNode(toggleVersionsBtn)
      expect(
        detailDialog!.findAll((node) => node.attributes.has("data-plugin-version")).length
      ).toBe(4)
      expect(detailDialog?.textContent).toContain("v1.0.0")

      await clickNode(toggleVersionsBtn)
      expect(
        detailDialog!.findAll((node) => node.attributes.has("data-plugin-version")).length
      ).toBe(3)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("renders dynamic server-defined marketplace categories and localized labels", async () => {
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-08T00:00:00Z",
      categories: [
        {
          id: "redshitone",
          labels: { zh: "赤石科技", en: "Redshitone Tech" },
          icon: "zap",
        },
        {
          id: "campus",
          labels: { zh: "校园生活", en: "Campus Life" },
          icon: "compass",
        },
      ],
      plugins: [
        {
          id: "community.cursed",
          name: "Cursed Contraption",
          summary: "Bizarre redstone gadget",
          author: "tester",
          trust: "verified",
          categories: ["redshitone"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/cursed.zip",
              sha256: "f".repeat(64),
              size: 128,
              publishedAt: "2026-12-08T00:00:00Z",
            },
          ],
        },
        {
          id: "campus.canteen",
          name: "Campus Canteen",
          summary: "Menu lookup",
          author: "tester",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/canteen.zip",
              sha256: "e".repeat(64),
              size: 128,
              publishedAt: "2026-12-08T00:00:00Z",
            },
          ],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b1",
        composition: {
          id: "test.pm.dynamic-categories",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/dynamic-categories.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      const redshitoneCard = findButton(dom.container, "赤石科技 1")
      expect(redshitoneCard).toBeDefined()
      await act(async () => {
        const onClick = findReactProps(redshitoneCard!).onClick as (() => void) | undefined
        onClick?.()
      })
      const redshitoneGroup = dom.container.findAll(
        (node) => node.attributes.get("data-market-group") === "redshitone"
      )[0]
      expect(redshitoneGroup).toBeDefined()
      expect(dom.container.textContent).toContain("赤石科技")
      expect(redshitoneGroup?.textContent).toContain("Cursed Contraption")
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("requires confirmation for blobQuotaMB and discloses it in plugin details", async () => {
    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-14T00:00:00Z",
      plugins: [
        {
          id: "community.local-album",
          name: "本地相册",
          summary: "在本地保存插件图片",
          author: "community",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              blobQuotaMB: 24,
              zipUrl: "https://market.example.com/local-album.zip",
              sha256: "0".repeat(64),
              size: 128,
              publishedAt: "2026-12-14T00:00:00Z",
            },
          ],
        },
      ],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "https://market.example.com/index.json") {
        return new Response(JSON.stringify(marketIndex), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response("not found", { status: 404 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-blob-quota",
        composition: {
          id: "test.pm.blob-quota",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/index.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      if (!node) throw new Error("expected clickable node")
      await act(async () => {
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await vi.waitFor(() => expect(dom.container.textContent).toContain("本地相册"))

      await clickNode(findButton(dom.container, "安装"))
      expect(dom.container.textContent).toContain("24 MB")
      expect(dom.container.textContent).toContain("该插件声明需要本地文件存储空间")
      expect(
        dom.container.findAll((node) => node.attributes.get("data-install-blob-quota") === "24")
      ).toHaveLength(1)
      expect(
        fetchMock.mock.calls.some(([input]) => String(input).endsWith("/local-album.zip"))
      ).toBe(false)

      await clickNode(findButton(dom.container, "取消"))
      host.runtime.context
        .get("router")!
        .push({ route: "plugin-detail", params: { id: "community.local-album" } })
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.get("data-detail-blob-quota") === "24")
        ).toHaveLength(1)
      })

      expect(dom.container.textContent).toContain("本地文件存储配额")
      expect(
        dom.container.findAll((node) => node.attributes.get("data-release-blob-quota") === "24")
      ).toHaveLength(1)
    } finally {
      await dom.unmount()
      host.dispose()
    }
  })

  it("discloses customHosts in install confirmation dialog and plugin detail view", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-custom-hosts-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const zipBytes = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.yuzu-jukebox",
          name: "Yuzu Jukebox",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          entry: "index.js",
          customHosts: true,
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const zipSha = await sha256Hex(zipBytes)

    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-06T00:00:00Z",
      plugins: [
        {
          id: "community.yuzu-jukebox",
          name: "Yuzu Jukebox",
          summary: "连接自定义点歌服务器",
          author: "community",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              customHosts: true,
              zipUrl: "https://market.example.com/jukebox.zip",
              sha256: zipSha,
              size: zipBytes.byteLength,
              publishedAt: "2026-12-06T00:00:00Z",
            },
          ],
        },
      ],
    }

    let zipFetches = 0
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url === "https://market.example.com/index.json") {
          return new Response(JSON.stringify(marketIndex), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        if (url === "https://market.example.com/jukebox.zip") {
          zipFetches += 1
          return new Response(zipBytes, { status: 200 })
        }
        return new Response("not found", { status: 404 })
      })
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-custom-hosts",
        composition: {
          id: "test.pm.custom-hosts",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/index.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      if (!node) throw new Error("expected clickable node")
      await act(async () => {
        const props = findReactProps(node)
        const onMouseDown = props.onMouseDown as
          | ((event: {
              button: number
              ctrlKey: boolean
              defaultPrevented: boolean
              preventDefault: () => void
              currentTarget: { focus: () => void }
            }) => void)
          | undefined
        onMouseDown?.({
          button: 0,
          ctrlKey: false,
          defaultPrevented: false,
          preventDefault() {},
          currentTarget: { focus() {} },
        })
        const onClick = props.onClick
        if (typeof onClick === "function") onClick()
      })
    }

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      await act(async () => {
        host.runtime.context
          .get("router")!
          .replace({ route: "plugins", params: { tab: "categories" } })
      })
      await vi.waitFor(() => {
        expect(dom.container.textContent).toContain("Yuzu Jukebox")
      })

      // Even a verified plugin with no fixed hosts triggers confirmation when customHosts is true.
      const toyboxGroup = dom.container.findAll(
        (node) => node.attributes.get("data-market-group") === "toybox"
      )[0]!
      await clickNode(findButton(toyboxGroup, "安装"))
      expect(zipFetches).toBe(0)
      expect(dom.container.textContent).toContain("用户自定义外部服务器")
      expect(
        dom.container.findAll((node) => node.attributes.has("data-install-custom-hosts"))
      ).toHaveLength(1)

      await clickNode(findButton(dom.container, "继续安装"))
      await vi.waitFor(() => expect(zipFetches).toBe(1))

      const router = host.runtime.context.get("router")!
      router.push({ route: "plugin-detail", params: { id: "community.yuzu-jukebox" } })
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      expect(dom.container.textContent).toContain("声明访问的站点")
      expect(dom.container.textContent).toContain("用户自定义外部服务器")
      expect(
        dom.container.findAll((node) => node.attributes.has("data-detail-custom-hosts"))
      ).toHaveLength(1)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("falls back to installed manifest customHosts in Available versions when current release metadata omits it", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-custom-hosts-fallback-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const zipBytes = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.yuzu-jukebox",
          name: "Yuzu Jukebox",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          entry: "index.js",
          hosts: ["music.163.com"],
          customHosts: true,
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const zipSha = await sha256Hex(zipBytes)

    // Registry release has explicit hosts but lacks customHosts, while installed manifest has customHosts: true
    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-06T00:00:00Z",
      plugins: [
        {
          id: "community.yuzu-jukebox",
          name: "Yuzu Jukebox",
          summary: "连接自定义点歌服务器",
          author: "community",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              hosts: ["music.163.com"],
              zipUrl: "https://market.example.com/jukebox.zip",
              sha256: zipSha,
              size: zipBytes.byteLength,
              publishedAt: "2026-12-06T00:00:00Z",
            },
          ],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url === "https://market.example.com/index.json") {
          return new Response(JSON.stringify(marketIndex), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        if (url === "https://market.example.com/jukebox.zip") {
          return new Response(zipBytes, { status: 200 })
        }
        return new Response("not found", { status: 404 })
      })
    )

    const packages = new PluginPackageStore({ backend: createMemoryPackageBackend() })
    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-custom-hosts-fallback",
        composition: {
          id: "test.pm.custom-hosts-fallback",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/index.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages,
      }
    )

    const dom = mountDom()
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const pkgRuntime = host.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(zipBytes)
      const router = host.runtime.context.get("router")!
      router.push({ route: "plugin-detail", params: { id: "community.yuzu-jukebox" } })

      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })

      const versionRow = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-version") === "1.0.0"
      )[0]!
      expect(versionRow.textContent).toContain("music.163.com")
      expect(versionRow.textContent).toContain("用户自定义外部服务器")
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("registers 3 plugin-scoped bottom tabs when market is enabled and syncs the updates badge", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-scoped-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const installedZipV1 = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.toy",
          name: "Community Toy",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          categories: ["toybox"],
          entry: "index.js",
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-07T00:00:00Z",
      plugins: [
        {
          id: "community.toy",
          name: "Community Toy",
          summary: "Toy plugin",
          author: "tester",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "1.2.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1.2/toy.zip",
              sha256: "a".repeat(64),
              size: 120,
              publishedAt: "2026-12-07T00:00:00Z",
            },
          ],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-scoped-nav",
        composition: {
          id: "test.pm.scoped-nav",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom()
    try {
      await host.bootstrap()
      // No plugin-scoped bottom tabs while market is disabled.
      expect(
        host.ui!.getSnapshot().navigation.filter((item) => item.scope === "plugin")
      ).toHaveLength(0)

      const pkgRuntime = host.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(installedZipV1)
      host.preferences.setMarketEnabled(true)

      const scopedItems = () =>
        host
          .ui!.getSnapshot()
          .navigation.filter(
            (item) => item.pluginId === pluginManagerPlugin.manifest.id && item.scope === "plugin"
          )

      expect(scopedItems().map((item) => item.id)).toEqual([
        "plugins-discover",
        "plugins-categories",
        "plugins-installed",
      ])
      expect(scopedItems().map((item) => item.params)).toEqual([
        undefined,
        { tab: "categories" },
        { tab: "installed" },
      ])
      expect(scopedItems().find((item) => item.id === "plugins-installed")?.badge).toBeUndefined()

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await vi.waitFor(() => {
        expect(scopedItems().find((item) => item.id === "plugins-installed")?.badge).toBeDefined()
      })

      // Turning market off removes the scoped bottom tabs cleanly.
      host.preferences.setMarketEnabled(false)
      expect(scopedItems()).toHaveLength(0)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("renders Discover tab with updates banner, auto-collapsed completed bundles, recent shelf, and appearance roles", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-discover-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const installedZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.toy",
          name: "Community Toy",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          categories: ["toybox"],
          entry: "index.js",
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-07T12:00:00Z",
      plugins: [
        {
          id: "community.toy",
          name: "Community Toy",
          summary: "Toy plugin",
          author: "tester",
          trust: "verified",
          categories: ["toybox"],
          versions: [
            {
              version: "1.2.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1.2/toy.zip",
              sha256: "a".repeat(64),
              size: 120,
              publishedAt: "2026-12-07T10:00:00Z",
            },
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1.0/toy.zip",
              sha256: "b".repeat(64),
              size: 110,
              publishedAt: "2026-12-01T10:00:00Z",
            },
          ],
        },
        {
          id: "community.expressive",
          name: "Material Expressive",
          summary: "Theme & Shell pack",
          author: "designer",
          trust: "verified",
          categories: ["theme", "shell"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/expressive.zip",
              sha256: "c".repeat(64),
              size: 200,
              publishedAt: "2026-12-07T08:00:00Z",
            },
          ],
        },
      ],
      bundles: [
        {
          id: "completed-pack",
          name: "已开启组合包",
          schoolId: "*",
          pluginIds: ["community.toy"],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-discover",
        composition: {
          id: "test.pm.discover",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom()
    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      expect(node).toBeDefined()
      await act(async () => {
        const props = findReactProps(node!)
        const onClick = props.onClick as (() => void) | undefined
        onClick?.()
      })
    }

    try {
      await host.bootstrap()
      const pkgRuntime = host.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(installedZip)
      host.preferences.setMarketEnabled(true)

      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins" })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.has("data-market-recent")).length
        ).toBe(1)
      })

      // Updates banner appears and navigates to Installed tab.
      const updatesBanner = dom.container.findAll((node) =>
        node.attributes.has("data-market-updates-banner")
      )[0]
      expect(updatesBanner?.textContent).toContain("有 1 个已安装插件可更新")

      // Completed bundles auto-collapse into a compact bar and can expand on demand.
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-bundles-collapsed")).length
      ).toBe(1)
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-market-bundles-toggle"))[0]
      )
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-bundles-collapsed")).length
      ).toBe(0)
      expect(
        dom.container.findAll(
          (node) => node.attributes.get("data-market-bundle") === "completed-pack"
        ).length
      ).toBe(1)

      // Recent shelf and Featured appearance show freshness and theme/shell role tags.
      const recentSection = dom.container.findAll((node) =>
        node.attributes.has("data-market-recent")
      )[0]!
      expect(recentSection.textContent).toContain("刚更新")
      expect(recentSection.textContent).toContain("新上架")

      const appearanceSection = dom.container.findAll((node) =>
        node.attributes.has("data-market-discover-appearance")
      )[0]!
      expect(
        appearanceSection.findAll((node) => node.attributes.get("data-market-role") === "theme")
          .length
      ).toBe(1)
      expect(
        appearanceSection.findAll((node) => node.attributes.get("data-market-role") === "shell")
          .length
      ).toBe(1)

      // Clicking "去更新" switches to the installed tab.
      await clickNode(findButton(updatesBanner!, "去更新"))
      expect(router.current.getSnapshot().params.tab).toBe("installed")
      expect(
        dom.container.findAll(
          (node) => node.attributes.get("data-plugin-active-tab") === "installed"
        ).length
      ).toBe(1)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("sorts plugins deterministically, supports hide-installed filter, and folds large categories by default", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-folding-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const encoder = new TextEncoder()
    const installedAppearanceZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "appearance.installed",
          name: "已安装主题",
          version: "1.0.0",
          apiVersion: 1,
          kind: "theme",
          categories: ["theme"],
          entry: "index.js",
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })
    const makeMarketEntry = (
      id: string,
      name: string,
      publishedAt: string,
      extra?: Partial<MarketplaceIndex["plugins"][number]> & {
        formFactors?: ("web" | "mobile" | "desktop")[]
      }
    ) => ({
      id,
      name,
      summary: `${name} summary`,
      author: "tester",
      trust: extra?.trust ?? ("verified" as const),
      ...(extra?.withdrawn ? { withdrawn: extra.withdrawn } : {}),
      categories: extra?.categories ?? ["theme"],
      versions: [
        {
          version: "1.0.0",
          apiVersion: 1,
          platforms: ["web", "android"] as ("web" | "android")[],
          ...(extra?.formFactors === undefined
            ? {}
            : { formFactors: extra.formFactors as ("mobile" | "desktop")[] }),
          zipUrl: `v1/${id}.zip`,
          sha256: "d".repeat(64),
          size: 120,
          publishedAt,
        },
      ],
    })

    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-08T00:00:00Z",
      plugins: [
        makeMarketEntry("appearance.withdrawn", "已下架主题", "2026-12-07T00:00:00Z", {
          withdrawn: { reason: "已停止维护" },
        }),
        makeMarketEntry("appearance.installed", "已安装主题", "2026-12-07T00:00:00Z"),
        makeMarketEntry("appearance.unreviewed", "未审核主题", "2026-12-07T00:00:00Z", {
          trust: "unreviewed",
        }),
        makeMarketEntry("appearance.desktop", "桌面专属主题", "2026-12-07T00:00:00Z", {
          formFactors: ["desktop"],
        }),
        makeMarketEntry("appearance.older", "旧版主题", "2026-11-01T00:00:00Z"),
        makeMarketEntry("appearance.newest", "最新主题", "2026-12-08T00:00:00Z"),
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-folding",
        composition: {
          id: "test.pm.folding",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    // Mount in mobile viewport to test mobile fold limit (3) + desktop-only demotion.
    const dom = mountDom({ mobile: true })
    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      expect(node).toBeDefined()
      await act(async () => {
        const props = findReactProps(node!)
        const onClick = props.onClick as (() => void) | undefined
        onClick?.()
      })
    }

    try {
      await host.bootstrap()
      const pkgRuntime = host.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(installedAppearanceZip)
      host.preferences.setMarketEnabled(true)

      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins", params: { tab: "categories" } })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.get("data-market-group") === "appearance")
            .length
        ).toBe(1)
      })

      const appearanceGroup = () =>
        dom.container.findAll(
          (node) => node.attributes.get("data-market-group") === "appearance"
        )[0]!

      // Mobile folds 6 items down to 3 visible + toggle button ("展开其余 3 个插件").
      expect(
        appearanceGroup().findAll((node) => node.attributes.has("data-market-detail")).length
      ).toBe(3)
      const toggleBtn = appearanceGroup().findAll(
        (node) => node.attributes.get("data-market-group-toggle") === "appearance"
      )[0]
      expect(toggleBtn?.textContent).toContain("展开其余 3 个插件")

      // Expanding reveals all 6 items in deterministic recommended order (newest verified first, withdrawn last).
      await clickNode(toggleBtn)
      const orderedIds = appearanceGroup()
        .findAll((node) => node.attributes.has("data-market-detail"))
        .map((node) => node.attributes.get("data-market-detail"))
      expect(orderedIds).toEqual([
        "appearance.newest",
        "appearance.older",
        "appearance.desktop",
        "appearance.unreviewed",
        "appearance.installed",
        "appearance.withdrawn",
      ])

      // Toggling "仅看未安装" inside the Filter & Sort modal hides the installed plugin.
      await clickNode(
        dom.container.findAll((node) => node.attributes.has("data-market-filter-trigger"))[0]
      )
      const hideInstalledSwitch =
        dom.container.findAll((node) => node.attributes.has("data-market-hide-installed"))[0] ??
        (document.body as unknown as MiniDomNode).findAll((node) =>
          node.attributes.has("data-market-hide-installed")
        )[0]
      await act(async () => {
        const onClick = findReactProps(hideInstalledSwitch!).onClick as
          | ((event: { isPropagationStopped: () => boolean; stopPropagation: () => void }) => void)
          | undefined
        onClick?.({ isPropagationStopped: () => false, stopPropagation: () => {} })
      })
      const filteredIds = appearanceGroup()
        .findAll((node) => node.attributes.has("data-market-detail"))
        .map((node) => node.attributes.get("data-market-detail"))
      expect(filteredIds).not.toContain("appearance.installed")
      expect(filteredIds).toHaveLength(5)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("supports horizontal swipe category switching and header search trigger from installed tab", async () => {
    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-08T00:00:00Z",
      plugins: [
        {
          id: "appearance.mint",
          name: "Mint Theme",
          summary: "Mint palette",
          author: "alice",
          trust: "verified",
          categories: ["theme"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/mint.zip",
              sha256: "a".repeat(64),
              size: 120,
              publishedAt: "2026-12-07T00:00:00Z",
            },
          ],
        },
        {
          id: "campus.bus",
          name: "校园班车",
          summary: "校车查询",
          author: "bob",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web", "android"],
              zipUrl: "v1/bus.zip",
              sha256: "b".repeat(64),
              size: 120,
              publishedAt: "2026-12-07T00:00:00Z",
            },
          ],
        },
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    )

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-swipe",
        composition: {
          id: "test.pm.swipe",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom({ mobile: true })
    try {
      await host.bootstrap()
      host.slots!.declare({ name: "shell.header.actions", kind: "list" })
      host.preferences.setMarketEnabled(true)
      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins" })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      const headerActionEntry = host
        .slots!.select("shell.header.actions")
        .find((entry) => entry.id === "plugins-header-actions")!

      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={headerActionEntry} slots={host.slots} i18n={host.i18n} />
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.has("data-plugin-search-trigger")).length
        ).toBe(1)
      })

      expect(
        dom.container
          .findAll((node) => node.attributes.get("data-plugin-tab-panel") === "discover")[0]
          ?.attributes.has("data-plugin-tab-transition")
      ).toBe(false)

      await act(async () => {
        router.replace({ route: "plugins", params: { tab: "installed" } })
      })
      expect(
        dom.container
          .findAll((node) => node.attributes.get("data-plugin-tab-panel") === "installed")[0]
          ?.attributes.get("data-plugin-tab-transition")
      ).toBe("next")

      // Clicking header search while on Installed tab switches to Categories and opens search.
      const searchTrigger = dom.container.findAll((node) =>
        node.attributes.has("data-plugin-search-trigger")
      )[0]!
      await act(async () => {
        const onClick = findReactProps(searchTrigger).onClick as (() => void) | undefined
        onClick?.()
      })
      expect(router.current.getSnapshot().params.tab).toBe("categories")
      expect(
        dom.container
          .findAll((node) => node.attributes.get("data-plugin-tab-panel") === "categories")[0]
          ?.attributes.get("data-plugin-tab-transition")
      ).toBe("prev")
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-search")).length
      ).toBe(1)

      // Close search so we can test swiping across categories cleanly.
      const cancelBtn = dom.container.findAll((node) =>
        node.attributes.has("data-market-search-cancel")
      )[0]!
      await act(async () => {
        const onClick = findReactProps(cancelBtn).onClick as (() => void) | undefined
        onClick?.()
      })

      // Closing search returns to the Categories directory (cards only).
      expect(
        dom.container.findAll((node) => node.attributes.has("data-market-category-cards")).length
      ).toBe(1)
      expect(dom.container.findAll((node) => node.attributes.has("data-market-group")).length).toBe(
        0
      )

      // Tapping the Appearance card enters the Appearance category view.
      const appearanceCard = dom.container.findAll(
        (node) => node.attributes.get("data-market-category-card") === "appearance"
      )[0]!
      await act(async () => {
        const onClick = findReactProps(appearanceCard).onClick as (() => void) | undefined
        onClick?.()
      })
      expect(
        dom.container.findAll((node) => node.attributes.get("data-market-group") === "appearance")
          .length
      ).toBe(1)
      expect(
        dom.container.findAll((node) => node.attributes.get("data-market-group") === "campus")
          .length
      ).toBe(0)

      // Tapping back returns to the directory, and tapping Campus enters Campus.
      const backBtn = dom.container.findAll((node) =>
        node.attributes.has("data-market-category-back")
      )[0]!
      await act(async () => {
        const onClick = findReactProps(backBtn).onClick as (() => void) | undefined
        onClick?.()
      })
      const campusCard = dom.container.findAll(
        (node) => node.attributes.get("data-market-category-card") === "campus"
      )[0]!
      await act(async () => {
        const onClick = findReactProps(campusCard).onClick as (() => void) | undefined
        onClick?.()
      })
      expect(
        dom.container.findAll((node) => node.attributes.get("data-market-group") === "campus")
          .length
      ).toBe(1)
      expect(
        dom.container.findAll((node) => node.attributes.get("data-market-group") === "appearance")
          .length
      ).toBe(0)
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("keeps newly installed theme plugins in place without sinking/folding and offers immediate apply in market and detail", async () => {
    let blobCounter = 0
    const encoder = new TextEncoder()
    const targetThemeZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "appearance.mint",
          name: "薄荷主题",
          version: "1.0.0",
          apiVersion: 1,
          kind: "theme",
          categories: ["theme"],
          entry: "index.js",
          inject: ["ui"],
        })
      ),
      "index.js": encoder.encode(
        `export default { apply(ctx) { ctx.ui.registerTheme({ id: "mint", name: "Mint", css: ":root { --primary: green; }" }) } }\n`
      ),
    })
    const targetHash = await sha256Hex(targetThemeZip)

    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code =
        blob instanceof Blob
          ? `export default { apply(ctx) { ctx.ui.registerTheme({ id: "mint", name: "Mint", css: ":root { --primary: green; }" }) } }`
          : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-pin-theme-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const makeThemeEntry = (
      id: string,
      name: string,
      publishedAt: string,
      sha256 = "e".repeat(64)
    ) => ({
      id,
      name,
      summary: `${name} summary`,
      author: "tester",
      trust: "verified" as const,
      categories: ["theme"],
      versions: [
        {
          version: "1.0.0",
          apiVersion: 1,
          platforms: ["web", "android"] as ("web" | "android")[],
          zipUrl: `v1/${id}.zip`,
          sha256,
          size: 120,
          publishedAt,
        },
      ],
    })

    const marketIndex: MarketplaceIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-08T00:00:00Z",
      plugins: [
        makeThemeEntry("appearance.mint", "薄荷主题", "2026-12-08T00:00:00Z", targetHash),
        makeThemeEntry("appearance.a", "主题 A", "2026-12-07T00:00:00Z"),
        makeThemeEntry("appearance.b", "主题 B", "2026-12-06T00:00:00Z"),
        makeThemeEntry("appearance.c", "主题 C", "2026-12-05T00:00:00Z"),
        makeThemeEntry("appearance.d", "主题 D", "2026-12-04T00:00:00Z"),
        makeThemeEntry("appearance.e", "主题 E", "2026-12-03T00:00:00Z"),
      ],
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url === "https://market.example.com/v1/appearance.mint.zip") {
          return new Response(targetThemeZip, { status: 200 })
        }
        return new Response(JSON.stringify(marketIndex), { status: 200 })
      })
    )

    const shellPlugin = definePlugin({
      manifest: {
        id: "orahako.shell",
        name: "Default Shell",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "shell",
        required: true,
        entry: "index.js",
        inject: ["ui"],
      },
      inject: ["ui"] as const,
      apply(ctx) {
        ctx.ui.registerShell(
          { id: "default", name: "默认界面", supportsThemes: true },
          (props) => props.children
        )
      },
    })

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-pin",
        composition: {
          id: "test.pm.pin",
          version: 1,
          defaults: { shell: "orahako.shell:default" },
          market: { indexUrl: "https://market.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: shellPlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          shellPlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom({ mobile: true })
    const clickNode = async (node: MiniDomNode | undefined): Promise<void> => {
      expect(node).toBeDefined()
      await act(async () => {
        const props = findReactProps(node!)
        const onClick = props.onClick as (() => void) | undefined
        onClick?.()
      })
    }

    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins" })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )

      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.has("data-market-discover-appearance"))
            .length
        ).toBe(1)
      })

      const appearanceSection = () =>
        dom.container.findAll((node) => node.attributes.has("data-market-discover-appearance"))[0]!

      // Before install, appearance.mint is first in the folded 3-item list.
      expect(
        appearanceSection()
          .findAll((node) => node.attributes.has("data-market-detail"))
          .map((node) => node.attributes.get("data-market-detail"))
      ).toEqual(["appearance.mint", "appearance.a", "appearance.b"])

      // Install appearance.mint from the market card.
      const installBtn = findButton(appearanceSection(), "安装")
      await clickNode(installBtn)

      await vi.waitFor(() => {
        expect(
          appearanceSection().findAll(
            (node) => node.attributes.get("data-plugin-apply-theme") === "appearance.mint:mint"
          ).length
        ).toBe(1)
      })

      // appearance.mint MUST stay first in the visible list (not sink to bottom or get folded).
      expect(
        appearanceSection()
          .findAll((node) => node.attributes.has("data-market-detail"))
          .map((node) => node.attributes.get("data-market-detail"))
      ).toEqual(["appearance.mint", "appearance.a", "appearance.b"])

      // Navigating to mobile PluginDetailPage also exposes "应用主题" in the detail action bar.
      router.push({ route: "plugin-detail", params: { id: "appearance.mint" } })
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )
      const detailApplyBtn = dom.container.findAll(
        (node) => node.attributes.get("data-plugin-apply-theme") === "appearance.mint:mint"
      )[0]
      expect(detailApplyBtn?.textContent).toContain("应用主题")

      await clickNode(detailApplyBtn)
      expect(host.preferences.getActiveTheme()).toBe("appearance.mint:mint")
    } finally {
      await dom.unmount()
      host.dispose()
      vi.unstubAllGlobals()
    }
  })

  it("shows a pre-picker warning dialog for ZIP sideload and respects don't-show-again", async () => {
    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-sideload-warn",
        composition: {
          id: "test.pm.sideload-warn",
          version: 1,
          defaults: {},
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )
    const dom = mountDom()

    const clickNode = async (node: MiniDomNode | undefined) => {
      expect(node).toBeDefined()
      await act(async () => {
        const props = findReactProps(node!)
        const onClick = props.onClick as
          ((e?: { stopPropagation(): void; isPropagationStopped(): boolean }) => void) | undefined
        onClick?.({ stopPropagation() {}, isPropagationStopped: () => false })
      })
    }

    try {
      await host.bootstrap()
      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins", params: { tab: "installed" } })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )

      const trigger = dom.container.findAll((node) =>
        node.attributes.has("data-plugin-sideload-trigger")
      )[0]
      const fileInput = dom.container.findAll((node) =>
        node.attributes.has("data-plugin-sideload-input")
      )[0]!
      const clickSpy = vi.fn()
      ;(fileInput as unknown as { click: () => void }).click = clickSpy

      // First click opens the warning dialog instead of triggering the file input.
      await clickNode(trigger)
      expect(clickSpy).not.toHaveBeenCalled()
      expect(
        dom.container.findAll((node) => node.attributes.has("data-plugin-sideload-dialog"))
      ).toHaveLength(1)

      // Check "不再提醒" and confirm -> triggers file picker and remembers preference.
      const dontShow = dom.container.findAll((node) =>
        node.attributes.has("data-plugin-sideload-dont-show")
      )[0]
      await clickNode(dontShow)
      const confirmBtn = dom.container.findAll((node) =>
        node.attributes.has("data-plugin-sideload-confirm")
      )[0]
      await clickNode(confirmBtn)
      expect(clickSpy).toHaveBeenCalledTimes(1)
      expect(
        dom.container.findAll((node) => node.attributes.has("data-plugin-sideload-dialog"))
      ).toHaveLength(0)

      // Subsequent click goes straight to the file picker without reopening the dialog.
      await clickNode(trigger)
      expect(clickSpy).toHaveBeenCalledTimes(2)
      expect(
        dom.container.findAll((node) => node.attributes.has("data-plugin-sideload-dialog"))
      ).toHaveLength(0)
    } finally {
      await dom.unmount()
      host.dispose()
    }
  })

  it("exposes market toolbar/view slots, detail footer slot, repository issues link, and device filter", async () => {
    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-10T00:00:00Z",
      plugins: [
        {
          id: "community.desktop-only",
          name: "Desktop Canvas",
          summary: "Desktop-only visual plugin",
          author: "author-a",
          trust: "verified",
          repository: "orahako-community/desktop-canvas",
          homepage: "https://github.com/orahako-community/desktop-canvas",
          categories: ["appearance"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              formFactors: ["desktop"],
              zipUrl: "https://example.com/desktop-canvas-1.0.0.zip",
              sha256: "a".repeat(64),
              size: 1024,
              publishedAt: "2026-12-10T00:00:00Z",
            },
          ],
        },
        {
          id: "community.mobile-ready",
          name: "Campus Helper",
          summary: "Works everywhere",
          author: "author-b",
          trust: "verified",
          repository: "orahako-community/campus-helper",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://example.com/campus-helper-1.0.0.zip",
              sha256: "b".repeat(64),
              size: 2048,
              publishedAt: "2026-12-10T00:00:00Z",
            },
          ],
        },
      ],
    }

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(marketIndex), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const customizerPlugin = definePlugin({
      manifest: {
        id: "community.market-customizer",
        name: "Market Customizer",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        providerIndependent: true,
      },
      inject: ["slots"] as const,
      apply(ctx) {
        ctx.slots.inject("plugins.market.toolbar", () =>
          ctx.slots.register({ id: "topo-toggle", slot: "plugins.market.toolbar" }, (owner) => (
            <button type="button" data-custom-topo-toggle={String(owner.filteredPlugins.length)}>
              Topo ({owner.filteredPlugins.length})
            </button>
          ))
        )
        ctx.slots.inject("plugins.market.view", () =>
          ctx.slots.register({ id: "topo-view", slot: "plugins.market.view" }, (owner) => (
            <div data-custom-topo-view={String(owner.filteredPlugins.length)}>
              <div data-custom-topo-list="">{owner.children}</div>
              <button
                type="button"
                data-custom-topo-node="community.desktop-only"
                onClick={() => owner.openPluginDetail("community.desktop-only")}
              >
                Map Node
              </button>
            </div>
          ))
        )
        ctx.slots.inject("plugins.detail.footer", () =>
          ctx.slots.register(
            { id: "community-comments", slot: "plugins.detail.footer" },
            (owner) => (
              <div
                data-custom-detail-footer={owner.pluginId}
                data-custom-detail-dialog={String(owner.inDialog)}
              >
                Comments for {owner.marketPlugin?.name ?? owner.pluginId}
              </div>
            )
          )
        )
      },
    })

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-market-customizer",
        composition: {
          id: "test.pm.market-customizer",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://customizer.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
            { id: customizerPlugin.manifest.id },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
          customizerPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom({ mobile: true })
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins", params: { tab: "categories" } })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )

      // Enter "All plugins" from the Categories directory so toolbar & view slots render.
      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.has("data-market-browse-all")).length
        ).toBe(1)
      })
      const browseAllBtn = dom.container.findAll((node) =>
        node.attributes.has("data-market-browse-all")
      )[0]!
      await act(async () => {
        const onClick = findReactProps(browseAllBtn).onClick as (() => void) | undefined
        onClick?.()
      })

      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.has("data-custom-topo-toggle")).length
        ).toBe(1)
      })

      // Custom toolbar & chain view slots receive the live filtered plugin count.
      expect(
        dom.container
          .findAll((node) => node.attributes.has("data-custom-topo-toggle"))[0]
          ?.attributes.get("data-custom-topo-toggle")
      ).toBe("2")
      expect(
        dom.container
          .findAll((node) => node.attributes.has("data-custom-topo-view"))[0]
          ?.attributes.get("data-custom-topo-view")
      ).toBe("2")

      // On mobile, opening the Filter & Sort modal reveals "This device only" because community.desktop-only is desktop-only.
      const filterTrigger = dom.container.findAll((node) =>
        node.attributes.has("data-market-filter-trigger")
      )[0]!
      await act(async () => {
        const onClick = findReactProps(filterTrigger).onClick as (() => void) | undefined
        onClick?.()
      })
      const deviceToggle =
        dom.container.findAll((node) => node.attributes.has("data-market-current-device"))[0] ??
        (document.body as unknown as MiniDomNode).findAll((node) =>
          node.attributes.has("data-market-current-device")
        )[0]
      expect(deviceToggle).toBeDefined()
      await act(async () => {
        const onClick = findReactProps(deviceToggle!).onClick as
          | ((event: { isPropagationStopped: () => boolean; stopPropagation: () => void }) => void)
          | undefined
        onClick?.({ isPropagationStopped: () => false, stopPropagation: () => {} })
      })
      expect(
        dom.container
          .findAll((node) => node.attributes.has("data-custom-topo-view"))[0]
          ?.attributes.get("data-custom-topo-view")
      ).toBe("1")

      // Clicking a map node in the custom view opens the detail route on mobile.
      const mapNode = dom.container.findAll((node) =>
        node.attributes.has("data-custom-topo-node")
      )[0]!
      await act(async () => {
        const onClick = findReactProps(mapNode).onClick as (() => void) | undefined
        onClick?.()
      })
      expect(router.current.getSnapshot().route).toBe("plugin-detail")
      expect(router.current.getSnapshot().params.id).toBe("community.desktop-only")

      // Render the detail page and verify repository Issues link + plugins.detail.footer slot.
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )

      await vi.waitFor(() => {
        expect(
          dom.container.findAll((node) => node.attributes.has("data-custom-detail-footer")).length
        ).toBe(1)
      })
      const footerNode = dom.container.findAll((node) =>
        node.attributes.has("data-custom-detail-footer")
      )[0]!
      expect(footerNode.attributes.get("data-custom-detail-footer")).toBe("community.desktop-only")
      expect(footerNode.attributes.get("data-custom-detail-dialog")).toBe("false")

      const issueLink = dom.container.findAll((node) =>
        node.attributes.has("data-plugin-detail-issues")
      )[0]!
      expect(issueLink.attributes.get("href")).toBe(
        "https://github.com/orahako-community/desktop-canvas/issues"
      )
    } finally {
      vi.unstubAllGlobals()
      await dom.unmount()
      host.dispose()
    }
  })

  it("loads companion download stats, displays counts in market/detail, and forwards stats to slots", async () => {
    const marketIndex = {
      schemaVersion: 1,
      updatedAt: "2026-12-10T00:00:00Z",
      plugins: [
        {
          id: "community.alpha",
          name: "Alpha",
          summary: "Alpha plugin",
          author: "author-a",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://example.com/alpha-1.0.0.zip",
              sha256: "a".repeat(64),
              size: 1024,
              publishedAt: "2026-12-10T00:00:00Z",
            },
          ],
        },
        {
          id: "community.beta",
          name: "Beta",
          summary: "Beta plugin",
          author: "author-b",
          trust: "verified",
          categories: ["campus"],
          versions: [
            {
              version: "1.0.0",
              apiVersion: 1,
              platforms: ["web"],
              zipUrl: "https://example.com/beta-1.0.0.zip",
              sha256: "b".repeat(64),
              size: 1024,
              publishedAt: "2026-12-10T00:00:00Z",
            },
          ],
        },
      ],
    }
    const statsPayload = {
      schemaVersion: 1,
      updatedAt: "2026-12-10T00:15:00Z",
      lastCompletedDay: "2026-12-09",
      plugins: {
        "community.alpha": { downloadsTotal: 1500, downloads7d: 20, downloads30d: 300 },
        "community.beta": { downloadsTotal: 420, downloads7d: 180, downloads30d: 400 },
      },
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/stats.json")) {
        return new Response(JSON.stringify(statsPayload), { status: 200 })
      }
      return new Response(JSON.stringify(marketIndex), { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const statsObserverPlugin = definePlugin({
      manifest: {
        id: "community.stats-observer",
        name: "Stats Observer",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        providerIndependent: true,
      },
      inject: ["slots"] as const,
      apply(ctx) {
        ctx.slots.inject("plugins.market.view", () =>
          ctx.slots.register({ id: "stats-view", slot: "plugins.market.view" }, (owner) => (
            <div
              data-slot-stats-alpha={String(owner.stats?.["community.alpha"]?.downloadsTotal ?? 0)}
            >
              {owner.children}
            </div>
          ))
        )
        ctx.slots.inject("plugins.detail.footer", () =>
          ctx.slots.register({ id: "stats-footer", slot: "plugins.detail.footer" }, (owner) => (
            <div data-detail-slot-downloads={String(owner.stats?.downloads7d ?? 0)} />
          ))
        )
      },
    })

    const host = new PluginHost(
      {
        appVersion: "0.17.0",
        appBuild: "b-market-stats",
        composition: {
          id: "test.pm.market-stats",
          version: 1,
          defaults: {},
          market: { indexUrl: "https://stats-test.example.com/plugins.json" },
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
            { id: statsObserverPlugin.manifest.id },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
          statsObserverPlugin,
        ],
      },
      {
        platformModules: { "@orahako/sdk": SdkNamespace },
        packages: new PluginPackageStore({ backend: createMemoryPackageBackend() }),
      }
    )

    const dom = mountDom({ mobile: true })
    try {
      await host.bootstrap()
      host.preferences.setMarketEnabled(true)
      const router = host.runtime.context.get("router")!
      router.replace({ route: "plugins", params: { tab: "categories" } })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )

      await vi.waitFor(() => {
        expect(
          dom.container.findAll(
            (node) => node.attributes.get("data-plugin-downloads") === "community.alpha"
          ).length
        ).toBe(1)
      })
      expect(
        dom.container
          .findAll((node) => node.attributes.has("data-slot-stats-alpha"))[0]
          ?.attributes.get("data-slot-stats-alpha")
      ).toBe("1500")

      // Navigate to detail page and confirm download row & footer slot stats.
      router.replace({ route: "plugin-detail", params: { id: "community.beta" } })
      const detailEntry = host.ui!.findPage("orahako.plugin-manager", "detail")!
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <ContributionOutlet entry={detailEntry} slots={host.slots} i18n={host.i18n} />
        </DialogScopeProvider>
      )

      await vi.waitFor(() => {
        expect(
          dom.container.findAll(
            (node) => node.attributes.get("data-detail-downloads") === "community.beta"
          ).length
        ).toBe(1)
      })
      expect(
        dom.container
          .findAll((node) => node.attributes.has("data-detail-slot-downloads"))[0]
          ?.attributes.get("data-detail-slot-downloads")
      ).toBe("180")
    } finally {
      vi.unstubAllGlobals()
      await dom.unmount()
      host.dispose()
    }
  })

  it("prioritizes external/toggleable plugins, folds large installed groups, and persists category collapse", async () => {
    let blobCounter = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      const code = blob instanceof Blob ? "export default { apply() {} }" : ""
      return `data:text/javascript;base64,${btoa(code)}#pm-installed-fold-${++blobCounter}`
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})

    const storageMap = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value)
      },
      removeItem: (key: string) => {
        storageMap.delete(key)
      },
    })

    const backend = createMemoryPackageBackend()
    const makeInstalledPlugins = () => {
      const feature = (id: string, name: string, isProtected = false) => ({
        isProtected,
        plugin: definePlugin({
          manifest: {
            id,
            name,
            version: "1.0.0",
            apiVersion: 1,
            entry: "index.js",
            kind: "feature",
            categories: ["general"],
          },
          apply() {},
        }),
      })

      const features = [
        feature("builtin.protected-1", "受保护内置 1", true),
        feature("builtin.protected-2", "受保护内置 2", true),
        feature("builtin.toggle-1", "可启停内置 1", false),
        feature("builtin.toggle-2", "可启停内置 2", false),
        feature("builtin.protected-3", "受保护内置 3", true),
      ]

      return {
        compositionPlugins: [
          { id: slotRegistryPlugin.manifest.id, protected: true },
          { id: uiRegistryPlugin.manifest.id, protected: true },
          { id: routerRuntimePlugin.manifest.id, protected: true },
          { id: i18nRegistryPlugin.manifest.id, protected: true },
          { id: storageRuntimePlugin.manifest.id, protected: true },
          { id: pluginManagerPlugin.manifest.id, protected: true },
          ...features.map((item) => ({
            id: item.plugin.manifest.id,
            ...(item.isProtected ? { protected: true } : {}),
          })),
        ],
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
          ...features.map((item) => item.plugin),
        ],
      }
    }

    const encoder = new TextEncoder()
    const externalZip = zipSync({
      "manifest.json": encoder.encode(
        JSON.stringify({
          id: "community.pinned-ext",
          name: "外部插件 A",
          version: "1.0.0",
          apiVersion: 1,
          kind: "feature",
          entry: "index.js",
          categories: ["general"],
        })
      ),
      "index.js": encoder.encode("export default { apply() {} }\n"),
    })

    const createHost = () => {
      const { compositionPlugins, plugins } = makeInstalledPlugins()
      return new PluginHost(
        {
          appVersion: "0.17.0",
          appBuild: "b1",
          composition: {
            id: "test.pm.installed-fold",
            version: 1,
            defaults: {},
            plugins: compositionPlugins,
          },
          plugins,
        },
        {
          platformModules: { "@orahako/sdk": SdkNamespace },
          packages: new PluginPackageStore({ backend }),
        }
      )
    }

    const host1 = createHost()
    const dom1 = mountDom({ mobile: true })

    try {
      await host1.bootstrap()
      const pkgRuntime = host1.runtime.context.get("packageRuntime")!
      await pkgRuntime.installPackage!(externalZip)

      const pageEntry = host1.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom1.render(
        <DialogScopeProvider container={dom1.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry} slots={host1.slots} i18n={host1.i18n} />
        </DialogScopeProvider>
      )

      const generalGroup = () =>
        dom1.container.findAll((node) => node.attributes.get("data-plugin-group") === "general")[0]!

      await vi.waitFor(() => {
        expect(generalGroup()).toBeDefined()
        expect(
          generalGroup().findAll((node) => node.attributes.has("data-plugin-detail")).length
        ).toBe(3)
      })

      // Top 3 visible items on mobile: external plugin first, then the two toggleable built-ins.
      const visibleIds = generalGroup()
        .findAll((node) => node.attributes.has("data-plugin-detail"))
        .map((node) => node.attributes.get("data-plugin-detail"))
      expect(visibleIds).toEqual(["community.pinned-ext", "builtin.toggle-1", "builtin.toggle-2"])

      // Expand remaining items in the group.
      const expandGroupBtn = generalGroup().findAll(
        (node) => node.attributes.get("data-installed-group-toggle") === "general"
      )[0]!
      expect(expandGroupBtn.textContent).toContain("展开其余 3 个插件")
      await act(async () => {
        const onClick = findReactProps(expandGroupBtn).onClick as (() => void) | undefined
        onClick?.()
      })

      expect(
        generalGroup().findAll((node) => node.attributes.has("data-plugin-detail")).length
      ).toBe(6)
      const collapseGroupBtn = generalGroup().findAll(
        (node) => node.attributes.get("data-installed-group-toggle") === "general"
      )[0]!
      expect(collapseGroupBtn.textContent).toContain("收起")

      // Collapse the entire category via its header toggle and verify state & persistence.
      const categoryToggle = generalGroup().findAll(
        (node) => node.attributes.get("data-installed-category-toggle") === "general"
      )[0]!
      expect(categoryToggle.textContent).toContain("6")
      expect(categoryToggle.attributes.get("aria-expanded")).toBe("true")

      await act(async () => {
        const onClick = findReactProps(categoryToggle).onClick as (() => void) | undefined
        onClick?.()
      })

      expect(
        generalGroup()
          .findAll((node) => node.attributes.get("data-installed-category-toggle") === "general")[0]
          ?.attributes.get("aria-expanded")
      ).toBe("false")
      expect(
        generalGroup().findAll((node) => node.attributes.has("data-plugin-detail")).length
      ).toBe(0)
    } finally {
      await dom1.unmount()
      host1.dispose()
    }

    // Remount with the same storage to verify collapsed state persisted.
    const host2 = createHost()
    const dom2 = mountDom({ mobile: true })

    try {
      await host2.bootstrap()
      const pageEntry2 = host2.ui!.findPage("orahako.plugin-manager", "plugins")!
      await dom2.render(
        <DialogScopeProvider container={dom2.container as never} scopedModal>
          <ContributionOutlet entry={pageEntry2} slots={host2.slots} i18n={host2.i18n} />
        </DialogScopeProvider>
      )

      const generalGroup2 = () =>
        dom2.container.findAll((node) => node.attributes.get("data-plugin-group") === "general")[0]!

      await vi.waitFor(() => {
        expect(generalGroup2()).toBeDefined()
      })
      const categoryToggle2 = generalGroup2().findAll(
        (node) => node.attributes.get("data-installed-category-toggle") === "general"
      )[0]!
      expect(categoryToggle2.attributes.get("aria-expanded")).toBe("false")
      expect(
        generalGroup2().findAll((node) => node.attributes.has("data-plugin-detail")).length
      ).toBe(0)

      // Expand category again.
      await act(async () => {
        const onClick = findReactProps(categoryToggle2).onClick as (() => void) | undefined
        onClick?.()
      })
      expect(
        generalGroup2()
          .findAll((node) => node.attributes.get("data-installed-category-toggle") === "general")[0]
          ?.attributes.get("aria-expanded")
      ).toBe("true")
      expect(
        generalGroup2().findAll((node) => node.attributes.has("data-plugin-detail")).length
      ).toBe(3)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      await dom2.unmount()
      host2.dispose()
    }
  })

  it("keeps companion provider plugins compatible while excluding and hiding inactive built-in school providers", async () => {
    const activeProvider = definePlugin({
      manifest: {
        id: "ysu.provider",
        name: "燕山大学",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "provider",
        entry: "index.js",
        categories: ["campus"],
      },
      apply() {},
    })
    const inactiveBuiltinProvider = definePlugin({
      manifest: {
        id: "orahako.demo.provider",
        name: "演示学校",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "provider",
        entry: "index.js",
        categories: ["campus"],
      },
      apply() {},
    })
    const companionProvider = definePlugin({
      manifest: {
        id: "ysu.provider.cpdaily",
        name: "今日校园登录扩展",
        version: "1.0.8",
        apiVersion: PLUGIN_API_VERSION,
        kind: "provider",
        entry: "index.js",
        categories: ["campus"],
        requires: { "ysu.provider": ">=1.0.0" },
      },
      apply() {},
    })
    const attendanceFeature = definePlugin({
      manifest: {
        id: "ysu.cpdaily.attendance",
        name: "查寝签到",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        categories: ["campus"],
        providerIndependent: true,
        requires: { "ysu.provider.cpdaily": ">=1.0.0" },
      },
      apply() {},
    })
    const demoDependentFeature = definePlugin({
      manifest: {
        id: "demo.only.feature",
        name: "演示专属功能",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        categories: ["campus"],
        providerIndependent: true,
        requires: { "orahako.demo.provider": ">=1.0.0" },
      },
      apply() {},
    })

    const host = new PluginHost(
      {
        appVersion: "0.15.0",
        appBuild: "test",
        composition: {
          id: "test.pm.provider-extensions",
          version: 1,
          defaults: {},
          plugins: [
            { id: slotRegistryPlugin.manifest.id, protected: true },
            { id: uiRegistryPlugin.manifest.id, protected: true },
            { id: routerRuntimePlugin.manifest.id, protected: true },
            { id: i18nRegistryPlugin.manifest.id, protected: true },
            { id: storageRuntimePlugin.manifest.id, protected: true },
            { id: pluginManagerPlugin.manifest.id, protected: true },
            { id: activeProvider.manifest.id },
            { id: inactiveBuiltinProvider.manifest.id },
            { id: companionProvider.manifest.id },
            { id: attendanceFeature.manifest.id },
            { id: demoDependentFeature.manifest.id },
          ],
        },
        plugins: [
          slotRegistryPlugin,
          uiRegistryPlugin,
          routerRuntimePlugin,
          i18nRegistryPlugin,
          storageRuntimePlugin,
          pluginManagerPlugin,
          activeProvider,
          inactiveBuiltinProvider,
          companionProvider,
          attendanceFeature,
          demoDependentFeature,
        ],
      },
      { platformModules: {} }
    )

    try {
      await host.bootstrap()
      const pluginManager = host.runtime.context.get("pluginManager")!
      pluginManager.setEnvironment!({
        scopeId: "ysu",
        activeScopePluginId: "ysu.provider",
        inactiveScopePluginIds: ["orahako.demo.provider"],
      })

      const pageEntry = host.ui!.findPage("orahako.plugin-manager", "plugins")!
      const html = renderToStaticMarkup(
        <ContributionOutlet entry={pageEntry} slots={host.slots} i18n={host.i18n} />
      )

      // Companion provider and its dependent feature stay visible and compatible.
      expect(html).toContain("今日校园登录扩展")
      expect(html).toContain("查寝签到")
      expect(html).not.toContain("缺少所需前置插件：ysu.provider.cpdaily")

      // Inactive built-in school provider is hidden from default Installed list,
      // and a feature requiring it is flagged as incompatible.
      expect(html).not.toContain("演示学校")
      expect(html).toContain("演示专属功能")
      expect(html).toContain("缺少所需前置插件：orahako.demo.provider")
    } finally {
      host.dispose()
    }
  })

  it("runAction resolves boolean success and rejects overlapping or failed actions", async () => {
    const toastSpy = vi.spyOn(toast, "error").mockImplementation(() => "toast-id" as never)
    const installing = createObservableSource<readonly string[]>([])
    const controller = createPluginManagerController({
      listInstalled: async () => [],
      installing,
    })

    expect(await controller.runAction("ok", async () => {})).toBe(true)
    expect(await controller.runAction("fail", async () => Promise.reject(new Error("boom")))).toBe(
      false
    )
    expect(toastSpy).toHaveBeenCalledWith("boom")

    const gate = Promise.withResolvers<void>()
    const first = controller.runAction("slow", () => gate.promise)
    expect(controller.activity.getSnapshot().busyId).toBe("slow")
    expect(await controller.runAction("overlap", async () => {})).toBe(false)
    gate.resolve()
    expect(await first).toBe(true)
    expect(controller.activity.getSnapshot().busyId).toBeNull()

    controller.dispose()
    expect(await controller.runAction("after-dispose", async () => {})).toBe(false)
  })

  it("confirms uninstall through Dialog and navigates back only after a successful runAction", async () => {
    const confirmSpy = vi.fn(() => true)
    vi.stubGlobal("window", { ...globalThis.window, confirm: confirmSpy })
    const manifest = {
      id: "campus.ext",
      name: "Campus Ext",
      version: "1.0.0",
      kind: "feature",
      entry: "index.js",
      apiVersion: 1,
    } as unknown as PluginManifest
    const marketPlugin: MarketplacePlugin = {
      id: "campus.ext",
      name: "Campus Ext",
      summary: "Demo",
      author: "tester",
      trust: "verified",
      categories: [],
      versions: [],
    }
    const uninstallPlugin = vi.fn(async () => {})
    const onUninstalled = vi.fn()
    const navigateBack = vi.fn()
    let succeed = false
    const runAction = vi.fn(async (_id: string, task: () => Promise<unknown>) => {
      try {
        await task()
        return succeed
      } catch {
        return false
      }
    })

    const t = (key: string, params?: Record<string, string | number>): string => {
      const raw = (pluginsDictionary.zh as Record<string, unknown>)[key]
      const text = typeof raw === "string" ? raw : key
      return params
        ? text.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ""))
        : text
    }

    const dom = mountDom()
    try {
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <PluginDetailContent
            pluginId="campus.ext"
            t={t}
            locale="zh"
            states={[{ manifest, source: "external", status: "active" } as PluginManagerState]}
            packages={[]}
            installing={[]}
            busyId={null}
            appVersion="1.0.0"
            platform="web"
            nativeCapabilities={[]}
            market={{
              index: { schemaVersion: 1, updatedAt: "", plugins: [marketPlugin] },
              stale: false,
            }}
            loadErrors={new Map()}
            enablePlugin={async () => {}}
            disablePlugin={() => {}}
            isProtected={() => false}
            runAction={runAction}
            uninstallPlugin={uninstallPlugin}
            installFromUrl={async () => manifest}
            onUninstalled={onUninstalled}
            openPluginDetail={() => {}}
            navigateBack={navigateBack}
          />
        </DialogScopeProvider>
      )
      const click = async (node: MiniDomNode | undefined) => {
        expect(node).toBeDefined()
        await act(async () => {
          const onClick = findReactProps(node!).onClick as (() => void) | undefined
          onClick?.()
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }

      // Cancel path never runs the uninstall task or window.confirm.
      await click(findButton(dom.container, "卸载"))
      expect(findButton(dom.container, "取消")).toBeDefined()
      await click(findButton(dom.container, "取消"))
      expect(uninstallPlugin).not.toHaveBeenCalled()
      expect(confirmSpy).not.toHaveBeenCalled()

      // runAction returning false leaves the user on the detail view without callbacks.
      await click(findButton(dom.container, "卸载"))
      await click(findButton(dom.container, "确定"))
      expect(uninstallPlugin).toHaveBeenCalledTimes(1)
      expect(onUninstalled).not.toHaveBeenCalled()
      expect(navigateBack).not.toHaveBeenCalled()

      // runAction resolving true invokes both callbacks and never touches window.confirm.
      succeed = true
      await click(findButton(dom.container, "卸载"))
      await click(findButton(dom.container, "确定"))
      expect(uninstallPlugin).toHaveBeenCalledTimes(2)
      expect(onUninstalled).toHaveBeenCalledWith("campus.ext")
      expect(navigateBack).toHaveBeenCalledTimes(1)
      expect(confirmSpy).not.toHaveBeenCalled()
    } finally {
      await dom.unmount()
      vi.unstubAllGlobals()
    }
  })

  it("confirms exclusive form-factor shell switches asynchronously without window.confirm", async () => {
    const confirmPrompt = vi
      .fn<(message: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    const setActiveShell = vi.fn()
    const ctx: AppearanceActionContext = {
      t: (key) => (pluginsDictionary.zh as unknown as Record<string, string>)[key] ?? key,
      uiSnapshot: {
        pages: [],
        navigation: [],
        navigationGroups: [],
        themes: [],
        shells: [
          {
            pluginId: "demo.shell",
            id: "alt",
            name: "Alt Shell",
            generation: 1,
            component: () => null,
          },
        ] as unknown as PluginUIServiceSnapshot["shells"],
      },
      activeShellId: "orahako.shell:default",
      defaultShellId: "orahako.shell:default",
      activeThemeId: "",
      locked: false,
      currentFormFactor: "desktop",
      confirmPrompt,
      setActiveShell,
    }

    const button = renderPluginAppearanceAction(ctx, "demo.shell", "active", "Alt Shell", [
      "mobile",
    ]) as ReactElement<{ onClick: () => Promise<void> }>
    expect(button).toBeDefined()
    await button.props.onClick()
    expect(confirmPrompt).toHaveBeenCalledTimes(1)
    expect(setActiveShell).not.toHaveBeenCalled()

    await button.props.onClick()
    expect(confirmPrompt).toHaveBeenCalledTimes(2)
    expect(setActiveShell).toHaveBeenCalledWith("demo.shell:alt")
  })
})
