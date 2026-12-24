import { act } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PluginRuntime } from "@orahako/kernel"
import { httpRuntimePlugin } from "@orahako/runtime-http"
import { i18nRegistryPlugin, type PluginI18nRegistry } from "@orahako/runtime-i18n"
import { routerRuntimePlugin } from "@orahako/runtime-router"
import { settingsRegistryPlugin } from "@orahako/runtime-settings"
import {
  ContributionOutlet,
  slotRegistryPlugin,
  type PluginSlotRegistry,
} from "@orahako/runtime-slots"
import { createScopedStorage, storageRuntimePlugin } from "@orahako/runtime-storage"
import {
  definePlugin,
  PLUGIN_API_VERSION,
  type PluginHttpService,
  type PluginRouterService,
} from "@orahako/sdk"
import {
  activitySettingsStore,
  formatDuration,
  isActivityDensity,
  networkActivityPlugin,
} from "../src/index"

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

function mountDom() {
  const globals = globalThis as Record<string, unknown>
  const prevWin = globals.window
  const prevDoc = globals.document
  const prevAct = globals.IS_REACT_ACT_ENVIRONMENT

  const fakeWin = {
    event: undefined,
    HTMLIFrameElement: class {},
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
  })

  globals.IS_REACT_ACT_ENVIRONMENT = true
  globals.window = fakeWin
  globals.document = docWithFactories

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
      globals.window = prevWin
      globals.document = prevDoc
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct
    },
  }
}

describe("@orahako/ui-network-activity", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("persists activity settings store in scoped local storage and formats durations", async () => {
    expect(isActivityDensity("compact")).toBe(true)
    expect(isActivityDensity("detailed")).toBe(true)
    expect(isActivityDensity("debug")).toBe(true)
    expect(isActivityDensity("invalid")).toBe(false)

    expect(formatDuration(12)).toBe("12ms")
    expect(formatDuration(1540)).toBe("1.5s")
    expect(formatDuration(12_400)).toBe("12s")

    const memory = new Map<string, string>()
    const storage = createScopedStorage("orahako.network-activity", {
      local: {
        getItem: async (key) => memory.get(key) ?? null,
        setItem: async (key, val) => {
          memory.set(key, val)
        },
        removeItem: async (key) => {
          memory.delete(key)
        },
      },
    })

    const first = activitySettingsStore.create(storage)
    first.actions.setDensity("debug")
    first.actions.setShowRequestLabel(false)
    first.actions.setShowTiming(true)
    first.actions.setShowCompletionCheck(false)
    first.actions.setShowMascots(true)
    first.actions.setLongMascots(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    first.dispose()

    const second = activitySettingsStore.create(storage)
    await vi.waitFor(() => expect(second.hydrated.getSnapshot()).toBe(true))
    expect(second.source.getSnapshot()).toEqual({
      density: "debug",
      showRequestLabel: false,
      showTiming: true,
      showCompletionCheck: false,
      showMascots: true,
      longMascots: true,
    })
    second.dispose()

    // Legacy v1 persisted payload without showRequestLabel migrates cleanly with default true
    const legacyMemory = new Map<string, string>()
    const legacyStorage = createScopedStorage("orahako.network-activity", {
      local: {
        getItem: async (key) => legacyMemory.get(key) ?? null,
        setItem: async (key, val) => {
          legacyMemory.set(key, val)
        },
        removeItem: async (key) => {
          legacyMemory.delete(key)
        },
      },
    })
    await legacyStorage.local.setItem(
      "settings",
      JSON.stringify({
        version: 1,
        state: {
          density: "compact",
          showTiming: true,
          showCompletionCheck: true,
          showMascots: false,
          longMascots: false,
        },
      })
    )
    const migrated = activitySettingsStore.create(legacyStorage)
    await vi.waitFor(() => expect(migrated.hydrated.getSnapshot()).toBe(true))
    expect(migrated.source.getSnapshot()).toEqual({
      density: "compact",
      showRequestLabel: true,
      showTiming: true,
      showCompletionCheck: true,
      showMascots: false,
      longMascots: false,
    })
    migrated.dispose()
  })

  it("registers strip, mascots, and settings category and renders pure derived-props views", async () => {
    vi.useFakeTimers()
    const runtime = new PluginRuntime()
    let http!: PluginHttpService
    let router!: PluginRouterService

    const observerPlugin = definePlugin({
      manifest: {
        id: "test.observer",
        name: "Observer",
        version: "1.0.0",
        apiVersion: PLUGIN_API_VERSION,
        kind: "feature",
        entry: "index.js",
        inject: ["http", "router", "i18n"],
      },
      inject: ["http", "router", "i18n"] as const,
      apply(ctx) {
        http = ctx.http
        router = ctx.router
        ctx.i18n.register({
          zh: { custom: { fetchGrades: "拉取成绩单" } },
          en: { custom: { fetchGrades: "Fetching grades" } },
        })
        ctx.http.activity.registerLabeler((url) =>
          url.includes("/grades") ? "custom.fetchGrades" : undefined
        )
        ctx.http.activity.registerClassifier((url) =>
          url.includes("/grades") ? "academic" : undefined
        )
      },
    })

    try {
      runtime.register(slotRegistryPlugin, "builtin")
      runtime.register(settingsRegistryPlugin, "builtin")
      runtime.register(i18nRegistryPlugin, "builtin")
      runtime.register(storageRuntimePlugin, "builtin")
      runtime.register(httpRuntimePlugin, "builtin")
      runtime.register(routerRuntimePlugin, "builtin", { initialHref: "/?route=overview" })
      runtime.register(networkActivityPlugin, "builtin")
      runtime.register(observerPlugin, "builtin")

      for (const id of [
        slotRegistryPlugin.manifest.id,
        settingsRegistryPlugin.manifest.id,
        i18nRegistryPlugin.manifest.id,
        storageRuntimePlugin.manifest.id,
        httpRuntimePlugin.manifest.id,
        routerRuntimePlugin.manifest.id,
        networkActivityPlugin.manifest.id,
        observerPlugin.manifest.id,
      ]) {
        await runtime.startAndWait(id)
      }

      const slots = runtime.context.get("slots") as PluginSlotRegistry
      const i18n = runtime.context.get("i18n") as PluginI18nRegistry
      const settings = runtime.context.get("settings")!

      // Declare shell slots after plugin started -> slots.inject activates!
      const disposeActivitySlot = slots.declare({ name: "shell.activity", kind: "list" })
      const disposeHeaderBelowSlot = slots.declare({ name: "shell.header.below", kind: "list" })
      const disposeOverlaySlot = slots.declare({ name: "shell.overlay", kind: "list" })

      const stripEntry = slots.select("shell.activity")[0]
      const panelEntry = slots.select("shell.header.below")[0]
      const mascotEntry = slots.select("shell.overlay")[0]
      const categoryEntry = settings.getSnapshot().find((c) => c.id === "network-activity")
      expect(stripEntry).toBeDefined()
      expect(panelEntry).toBeDefined()
      expect(mascotEntry).toBeDefined()
      expect(categoryEntry).toMatchObject({
        id: "network-activity",
        titleKey: "settings.title",
        descriptionKey: "settings.description",
      })

      // Settings category renders bilingual labels cleanly
      const settingsHtmlZh = renderToStaticMarkup(
        <ContributionOutlet entry={categoryEntry!} slots={slots} i18n={i18n} />
      )
      expect(settingsHtmlZh).toContain("显示模式")
      expect(settingsHtmlZh).toContain("简洁模式显示请求名称")
      expect(settingsHtmlZh).toContain("显示嘿咻")

      i18n.setLocale("en")
      const settingsHtmlEn = renderToStaticMarkup(
        <ContributionOutlet entry={categoryEntry!} slots={slots} i18n={i18n} />
      )
      expect(settingsHtmlEn).toContain("Display mode")
      expect(settingsHtmlEn).toContain("Show request name in compact mode")
      expect(settingsHtmlEn).toContain("Show Heixiu")
      i18n.setLocale("zh")

      // Active request renders external label in compact strip
      const finishReq = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "GET")
      const finishReq2 = http.activity.beginRequest("https://cer.ysu.edu.cn/login", "POST")
      const compactHtml = renderToStaticMarkup(
        <ContributionOutlet entry={stripEntry!} slots={slots} i18n={i18n} />
      )
      expect(compactHtml).toContain("拉取成绩单")
      expect(compactHtml).toContain("+1")

      // Interactive mount for mascots debounce + login route hiding + density modes
      const dom = mountDom()
      await dom.render(<ContributionOutlet entry={mascotEntry!} slots={slots} i18n={i18n} />)
      expect(dom.container.toHtml()).toBe("<div></div>")

      await act(async () => {
        vi.advanceTimersByTime(250)
      })
      expect(dom.container.toHtml()).toContain("data-network-mascots")

      // Navigating to login hides mascots immediately
      await act(async () => {
        router.push({ route: "login" })
      })
      expect(dom.container.toHtml()).not.toContain("data-network-mascots")

      // Switch store to detailed and debug modes via shared store instance
      const sharedStore = categoryEntry!.store as ReturnType<typeof activitySettingsStore.create>
      await act(async () => {
        sharedStore.actions.setDensity("detailed")
      })
      expect(
        renderToStaticMarkup(<ContributionOutlet entry={stripEntry!} slots={slots} i18n={i18n} />)
      ).toBe("")
      const detailedHtml = renderToStaticMarkup(
        <ContributionOutlet entry={panelEntry!} slots={slots} i18n={i18n} />
      )
      expect(detailedHtml).toContain("加载中")
      expect(detailedHtml).toContain("拉取成绩单")

      await act(async () => {
        finishReq("ok")
        finishReq2("error")
        sharedStore.actions.setDensity("debug")
      })
      await dom.render(<ContributionOutlet entry={panelEntry!} slots={slots} i18n={i18n} />)
      let finishReq3!: (outcome?: "ok" | "error" | "aborted") => void
      await act(async () => {
        finishReq3 = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "GET")
      })
      expect(dom.container.textContent).toContain("加载流")
      expect(dom.container.textContent).toContain("失败")
      await act(async () => {
        finishReq3("ok")
      })

      // Tasks render in every density, with no active request underneath.
      const download = http.activity.beginTask({ label: "安装示例插件", total: 1 })
      download.reportBytes(40, 100)
      const scan = http.activity.beginTask({ label: "扫描逸夫楼", total: 12 })
      scan.report()
      scan.report("error")
      const renderStrip = (): string =>
        renderToStaticMarkup(<ContributionOutlet entry={stripEntry!} slots={slots} i18n={i18n} />)
      const renderPanel = (): string =>
        renderToStaticMarkup(<ContributionOutlet entry={panelEntry!} slots={slots} i18n={i18n} />)
      // Debug density is still active from above.
      expect(renderPanel()).toContain("安装示例插件 40%")

      await act(async () => {
        sharedStore.actions.setDensity("detailed")
      })
      const detailedTasks = renderPanel()
      expect(detailedTasks).toContain("安装示例插件 40%")
      expect(detailedTasks).toContain("扫描逸夫楼 2/12")

      // Compact shows the first task plus a count, and settled tasks disappear.
      await act(async () => {
        sharedStore.actions.setDensity("compact")
      })
      await dom.render(<ContributionOutlet entry={stripEntry!} slots={slots} i18n={i18n} />)
      const compactTasks = renderStrip()
      expect(compactTasks).toContain("安装示例插件 40%")
      expect(compactTasks).toContain("+1")
      for (let i = 0; i < 10; i += 1) scan.report()
      download.report("ok")
      expect(renderStrip()).not.toContain("data-network-task")

      // Compact mode shows a brief checkmark animation when requests complete cleanly, then hides
      await act(async () => {
        vi.advanceTimersByTime(2_500)
        sharedStore.actions.setDensity("compact")
      })
      let finishCompact!: (outcome?: "ok" | "error" | "aborted") => void
      await act(async () => {
        finishCompact = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "GET")
      })
      expect(dom.container.textContent).toContain("拉取成绩单")
      expect(dom.container.toHtml()).toContain("animate-spin")
      await act(async () => {
        finishCompact("ok")
      })
      expect(dom.container.toHtml()).toContain('data-network-compact-done="ok"')
      await act(async () => {
        vi.advanceTimersByTime(1_000)
      })
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")

      // Compact mode shows a brief circle-exclamation when a request fails without recovering
      await act(async () => {
        vi.advanceTimersByTime(2_500)
        finishCompact = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "GET")
      })
      await act(async () => {
        finishCompact("error")
      })
      expect(dom.container.toHtml()).toContain('data-network-compact-done="error"')
      expect(dom.container.toHtml()).toContain("data-network-compact-done-dot")
      expect(dom.container.toHtml()).toContain("拉取成绩单失败")

      const findNode = (
        root: MiniDomNode,
        predicate: (node: MiniDomNode) => boolean
      ): MiniDomNode | undefined => {
        if (predicate(root)) return root
        for (const child of root.childNodes) {
          const found = findNode(child, predicate)
          if (found) return found
        }
        return undefined
      }
      const clickNode = (node: MiniDomNode) => {
        const propsKey = Object.keys(node).find((key) => key.startsWith("__reactProps$"))
        const props = propsKey
          ? (Reflect.get(node, propsKey) as { onClick?: () => void } | undefined)
          : undefined
        props?.onClick?.()
      }

      // Clicking the error badge opens the failure list popover and pauses auto-dismiss
      const errorTrigger = findNode(dom.container, (node) =>
        node.attributes.has("data-network-error-trigger")
      )
      expect(errorTrigger).toBeDefined()
      await act(async () => {
        clickNode(errorTrigger!)
      })
      expect(dom.container.toHtml()).toContain('data-network-error-popover=""')
      expect(dom.container.toHtml()).toContain("以下请求加载失败")
      await act(async () => {
        vi.advanceTimersByTime(5_000)
      })
      // Still visible while popover is open
      expect(dom.container.toHtml()).toContain('data-network-error-popover=""')

      // Closing the popover dismisses the error badge
      const closeErrorBtn = findNode(
        dom.container,
        (node) => node.attributes.get("aria-label") === "关闭"
      )
      expect(closeErrorBtn).toBeDefined()
      await act(async () => {
        clickNode(closeErrorBtn!)
      })
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")

      // A failed request followed by a successful retry to the same target shows the checkmark, not error
      let finishRetry1!: (outcome?: "ok" | "error" | "aborted") => void
      let finishRetry2!: (outcome?: "ok" | "error" | "aborted") => void
      await act(async () => {
        vi.advanceTimersByTime(2_500)
        finishRetry1 = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "POST")
      })
      await act(async () => {
        finishRetry2 = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "POST")
        finishRetry1("error")
      })
      await act(async () => {
        finishRetry2("ok")
      })
      expect(dom.container.toHtml()).toContain('data-network-compact-done="ok"')
      expect(dom.container.toHtml()).not.toContain('data-network-compact-done-dot=""')
      await act(async () => {
        vi.advanceTimersByTime(1_000)
      })
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")

      // Parallel burst where one request fails and another succeeds still surfaces the error exclamation,
      // even when both share the exact same label, category, and method (different URLs)
      let finishFailA!: (outcome?: "ok" | "error" | "aborted") => void
      let finishOkB!: (outcome?: "ok" | "error" | "aborted") => void
      await act(async () => {
        vi.advanceTimersByTime(2_500)
        finishFailA = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades?page=1", "POST")
        finishOkB = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades?page=2", "POST")
      })
      await act(async () => {
        finishFailA("error")
      })
      await act(async () => {
        finishOkB("ok")
      })
      expect(dom.container.toHtml()).toContain('data-network-compact-done="error"')
      const sameGroupTrigger = findNode(dom.container, (node) =>
        node.attributes.has("data-network-error-trigger")
      )
      expect(sameGroupTrigger).toBeDefined()
      await act(async () => {
        clickNode(sameGroupTrigger!)
      })
      expect(dom.container.toHtml()).toContain('data-network-error-popover=""')
      expect(dom.container.toHtml()).toContain('data-network-error-item=""')
      expect(dom.container.toHtml()).toContain("拉取成绩单")
      const closeSameGroupBtn = findNode(
        dom.container,
        (node) => node.attributes.get("aria-label") === "关闭"
      )
      await act(async () => {
        clickNode(closeSameGroupBtn!)
      })
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")
      await act(async () => {
        vi.advanceTimersByTime(2_500)
      })

      // Disabling showRequestLabel keeps only the spinner for requests while preserving task progress
      let finishSpinnerOnly1!: (outcome?: "ok" | "error" | "aborted") => void
      let finishSpinnerOnly2!: (outcome?: "ok" | "error" | "aborted") => void
      await act(async () => {
        sharedStore.actions.setShowRequestLabel(false)
        finishSpinnerOnly1 = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "GET")
        finishSpinnerOnly2 = http.activity.beginRequest("https://cer.ysu.edu.cn/login", "POST")
      })
      const spinnerOnlyHtml = renderStrip()
      expect(spinnerOnlyHtml).toContain("animate-spin")
      expect(spinnerOnlyHtml).not.toContain("拉取成绩单")
      expect(spinnerOnlyHtml).not.toContain("+1")

      let explicitTask!: ReturnType<typeof http.activity.beginTask>
      await act(async () => {
        explicitTask = http.activity.beginTask({ label: "导出课表", total: 2 })
        explicitTask.report()
      })
      const taskWhileHiddenHtml = renderStrip()
      expect(taskWhileHiddenHtml).toContain("导出课表 1/2")
      await act(async () => {
        explicitTask.report("ok")
        finishSpinnerOnly1("ok")
        finishSpinnerOnly2("ok")
        sharedStore.actions.setShowRequestLabel(true)
      })

      // Single-step tasks without byte progress display a plain label instead of "0/1",
      // and keep compact mode steady across polling request gaps until the task settles.
      let singleTask!: ReturnType<typeof http.activity.beginTask>
      let finishPoll!: (outcome?: "ok" | "error" | "aborted") => void
      await act(async () => {
        singleTask = http.activity.beginTask({ label: "重新计算培养方案", total: 1 })
        finishPoll = http.activity.beginRequest("https://jwxt.ysu.edu.cn/xywccx", "POST")
      })
      const singleTaskHtml = renderStrip()
      expect(singleTaskHtml).toContain("重新计算培养方案")
      expect(singleTaskHtml).not.toContain("0/1")
      await act(async () => {
        finishPoll("ok")
      })
      expect(dom.container.textContent).toContain("重新计算培养方案")
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")
      await act(async () => {
        singleTask.report("ok")
      })
      expect(dom.container.toHtml()).toContain("data-network-compact-done")
      await act(async () => {
        vi.advanceTimersByTime(1_000)
      })
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")

      // Disabling showCompletionCheck suppresses the compact checkmark animation
      await act(async () => {
        sharedStore.actions.setShowCompletionCheck(false)
        finishCompact = http.activity.beginRequest("https://jwxt.ysu.edu.cn/grades", "GET")
      })
      await act(async () => {
        finishCompact("ok")
      })
      expect(dom.container.toHtml()).not.toContain("data-network-compact-done")

      await dom.unmount()
      disposeActivitySlot()
      disposeHeaderBelowSlot()
      disposeOverlaySlot()
      expect(slots.select("shell.activity")).toHaveLength(0)
      expect(slots.select("shell.header.below")).toHaveLength(0)
      expect(slots.select("shell.overlay")).toHaveLength(0)
    } finally {
      runtime.dispose()
    }
  })
})
