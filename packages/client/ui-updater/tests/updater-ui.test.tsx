import { act, useSyncExternalStore, type ComponentProps, type ReactNode } from "react"
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  if (!g.window) g.window = {}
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

import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    loading: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
}))

import { toast } from "sonner"
import { DialogScopeProvider } from "@orahako/ui-primitives"
import type { PluginUpdateService } from "../src/index"
import {
  UpdaterAboutSection,
  UpdaterOverlay,
  updaterDictionary,
  type UpdateChannel,
} from "../src/index"
import type { UpdaterRuntimeState } from "../src/store"
import type { PwaInstallState } from "../src/pwa"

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
  blur(): void {}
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
    if (position === "afterbegin") return this.insertBefore(element, this.childNodes[0] ?? null)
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
      for (const child of node.childNodes) visit(child)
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

function mountDom() {
  const globals = globalThis as Record<string, unknown>
  const saved = new Map<string, unknown>()
  for (const key of [
    "window",
    "document",
    "IS_REACT_ACT_ENVIRONMENT",
    "HTMLFormElement",
    "HTMLSelectElement",
    "DocumentFragment",
    "HTMLElement",
    "Element",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "NodeFilter",
    "MutationObserver",
  ]) {
    saved.set(key, globals[key])
  }

  class MockDocumentFragment extends MiniDomNode {
    constructor() {
      super(11, "#document-fragment")
    }
  }

  const doc = new MiniDomNode(9, "#document")
  const fakeWin = {
    event: undefined,
    HTMLIFrameElement: class {},
    HTMLFormElement: class {},
    HTMLSelectElement: class extends MiniDomNode {},
    HTMLElement: MiniDomNode,
    getComputedStyle: () => ({ animationName: "none" }),
    requestAnimationFrame: (cb: () => void) => {
      cb()
      return 1
    },
    cancelAnimationFrame: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    location: { reload: () => {} },
  }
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
      const frag = new MockDocumentFragment()
      frag.ownerDocument = docWithFactories
      return frag
    },
    createTreeWalker() {
      return { nextNode: () => null }
    },
    body: new MiniDomNode(1, "BODY"),
  })
  docWithFactories.body.ownerDocument = docWithFactories

  Object.assign(globals, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: fakeWin,
    document: docWithFactories,
    HTMLFormElement: fakeWin.HTMLFormElement,
    HTMLSelectElement: fakeWin.HTMLSelectElement,
    DocumentFragment: MockDocumentFragment,
    HTMLElement: MiniDomNode,
    Element: MiniDomNode,
    getComputedStyle: fakeWin.getComputedStyle,
    requestAnimationFrame: fakeWin.requestAnimationFrame,
    cancelAnimationFrame: fakeWin.cancelAnimationFrame,
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    },
  })

  const container = docWithFactories.createElement("div")
  const root = createRoot(container as never)
  return {
    container,
    async render(node: ReactNode) {
      await act(async () => {
        root.render(node)
      })
    },
    async unmount() {
      await act(async () => {
        root.unmount()
      })
      for (const [key, value] of saved) {
        if (value === undefined) delete globals[key]
        else globals[key] = value
      }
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

async function clickNode(node: MiniDomNode | undefined): Promise<void> {
  expect(node).toBeDefined()
  await act(async () => {
    const onClick = findReactProps(node!).onClick as (() => void) | undefined
    onClick?.()
  })
}

function makeTranslator(dict: Record<string, unknown>) {
  return (key: string, params?: Record<string, string | number>): string => {
    const raw = dict[key]
    const text = typeof raw === "string" ? raw : key
    if (!params) return text
    return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
  }
}

const WEB_SHA = "a".repeat(64)
const APK_SHA = "b".repeat(64)

function makeUpdateService(overrides: Partial<PluginUpdateService>): PluginUpdateService {
  return {
    getMirrors: () => [{ label: "Direct", value: "" }],
    checkForUpdate: vi.fn(),
    downloadAndApply: vi.fn(async () => {}),
    applyAndRestart: vi.fn(async () => {}),
    resetToBuiltin: vi.fn(async () => {}),
    getNativePackageActions: () => [],
    downloadNativePackage: vi.fn(async () => {}),
    deliverNativePackage: vi.fn(async () => ({ completed: true })),
    clearNativePackageCache: async () => {},
    ...overrides,
  }
}

function deferred<T>() {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  return { promise, resolve, reject }
}

describe("ui-updater overlay and controls regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("retries install instead of re-downloading when APK delivery fails", async () => {
    const deliverNativePackage = vi
      .fn()
      .mockRejectedValueOnce(new Error("installer busy"))
      .mockResolvedValue({ completed: true })
    const downloadNativePackage = vi.fn(async () => {})
    const updater = makeUpdateService({
      getNativePackageActions: () => ["install"],
      deliverNativePackage,
      downloadNativePackage,
    })
    const storeState: UpdaterRuntimeState = {
      showDialog: true,
      updateInfo: {
        available: false,
        version: "1.3.0",
        downloadUrl: "",
        webChecksum: WEB_SHA,
        body: "",
        nativePackage: {
          kind: "apk",
          downloadUrl: "https://downloads.example.test/app.apk",
          checksum: APK_SHA,
        },
        shellUpdateRequired: true,
        releaseUrl: "",
      },
    }
    const listeners = new Set<() => void>()
    const props = {
      t: makeTranslator(updaterDictionary.zh) as never,
      locale: "zh" as const,
      useStore: <R,>(selector?: (s: UpdaterRuntimeState) => R): R =>
        useSyncExternalStore(
          (cb) => {
            listeners.add(cb)
            return () => listeners.delete(cb)
          },
          () => (selector ? selector(storeState) : (storeState as unknown as R))
        ),
      actions: {
        setShowDialog: vi.fn(),
        presentUpdate: vi.fn(),
        setUpdateInfo: vi.fn(),
      },
      updater,
      renderSlotChain: () => null,
    }

    const dom = mountDom()
    try {
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <UpdaterOverlay {...props} />
        </DialogScopeProvider>
      )
      await clickNode(findButton(dom.container, "下载安装包"))
      await clickNode(findButton(dom.container, "立即安装"))
      expect(deliverNativePackage).toHaveBeenCalledTimes(1)

      await clickNode(findButton(dom.container, "重试"))
      expect(deliverNativePackage).toHaveBeenCalledTimes(2)
      expect(downloadNativePackage).toHaveBeenCalledTimes(1)
    } finally {
      await dom.unmount()
    }
  })

  it("retries restart instead of re-downloading when web applyAndRestart fails", async () => {
    const applyAndRestart = vi
      .fn()
      .mockRejectedValueOnce(new Error("reload failed"))
      .mockResolvedValue(undefined)
    const downloadAndApply = vi.fn(async () => {})
    const updater = makeUpdateService({ applyAndRestart, downloadAndApply })
    const storeState: UpdaterRuntimeState = {
      showDialog: true,
      updateInfo: {
        available: true,
        version: "1.3.0",
        downloadUrl: "https://downloads.example.test/bundle.zip",
        webChecksum: WEB_SHA,
        body: "",
        nativePackage: null,
        shellUpdateRequired: false,
        releaseUrl: "",
      },
    }
    const props = {
      t: makeTranslator(updaterDictionary.zh) as never,
      locale: "zh" as const,
      useStore: <R,>(selector?: (s: UpdaterRuntimeState) => R): R =>
        selector ? selector(storeState) : (storeState as unknown as R),
      actions: {
        setShowDialog: vi.fn(),
        presentUpdate: vi.fn(),
        setUpdateInfo: vi.fn(),
      },
      updater,
      renderSlotChain: () => null,
    }

    const dom = mountDom()
    try {
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <UpdaterOverlay {...props} />
        </DialogScopeProvider>
      )
      await clickNode(findButton(dom.container, "下载更新"))
      await clickNode(findButton(dom.container, "立即重启"))
      expect(applyAndRestart).toHaveBeenCalledTimes(1)

      await clickNode(findButton(dom.container, "重试"))
      expect(applyAndRestart).toHaveBeenCalledTimes(2)
      expect(downloadAndApply).toHaveBeenCalledTimes(1)
    } finally {
      await dom.unmount()
    }
  })

  it("ignores in-flight check results after switching channel", async () => {
    const pending = deferred<Awaited<ReturnType<PluginUpdateService["checkForUpdate"]>>>()
    const checkForUpdate = vi.fn(() => pending.promise)
    const onPresentUpdate = vi.fn()
    const updater = makeUpdateService({ checkForUpdate })
    const state: { mirror: string; channel: UpdateChannel } = { mirror: "", channel: "stable" }
    const listeners = new Set<() => void>()
    const setChannel = vi.fn((next: UpdateChannel) => {
      state.channel = next
      for (const cb of listeners) cb()
    })

    const installSnapshot: PwaInstallState = {
      deferredPrompt: null,
      installed: false,
      isIos: false,
    }
    const useInstallState = <R,>(selector?: (s: PwaInstallState) => R): R =>
      useSyncExternalStore(
        () => () => {},
        () => (selector ? selector(installSnapshot) : (installSnapshot as unknown as R))
      )
    const props = {
      t: makeTranslator(updaterDictionary.zh) as never,
      locale: "zh" as const,
      useStore: <R,>(selector: (s: typeof state) => R): R =>
        useSyncExternalStore(
          (cb) => {
            listeners.add(cb)
            return () => listeners.delete(cb)
          },
          () => selector(state)
        ),
      actions: { setMirror: vi.fn(), setChannel },
      updater,
      currentVersion: "1.0.0",
      defaultChannel: "stable" as const,
      isNative: () => true,
      onPresentUpdate,
      promptPwaInstall: async () => undefined,
      useInstallState,
    }

    const dom = mountDom()
    try {
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <UpdaterAboutSection
            {...(props as unknown as ComponentProps<typeof UpdaterAboutSection>)}
          />
        </DialogScopeProvider>
      )
      await clickNode(findButton(dom.container, "检查更新"))
      expect(checkForUpdate).toHaveBeenCalledTimes(1)

      const channelRow = dom.container.findAll((n) => n.attributes.has("data-updater-channel"))[0]
      await clickNode(channelRow)
      const betaRadio = dom.container
        .findAll((n) => n.attributes.get("role") === "radio")
        .find((n) => n.textContent.includes("预览版"))
      await clickNode(betaRadio)
      expect(setChannel).toHaveBeenCalledWith("beta")

      await act(async () => {
        pending.resolve({
          available: true,
          version: "1.1.0",
          downloadUrl: "https://downloads.example.test/b.zip",
          webChecksum: WEB_SHA,
          body: "",
          nativePackage: null,
          shellUpdateRequired: false,
          releaseUrl: "",
        })
        await pending.promise
      })
      expect(onPresentUpdate).not.toHaveBeenCalled()
    } finally {
      await dom.unmount()
    }
  })

  it("confirms reset-to-builtin via Dialog and surfaces success and failure toasts", async () => {
    const checkForUpdate = vi.fn().mockRejectedValue(new Error("network down"))
    const resetToBuiltin = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("reset failed"))
    const updater = makeUpdateService({ checkForUpdate, resetToBuiltin })
    const state = { mirror: "", channel: "stable" as const }

    const dom = mountDom()
    try {
      await dom.render(
        <DialogScopeProvider container={dom.container as never} scopedModal>
          <UpdaterAboutSection
            {...({
              t: makeTranslator(updaterDictionary.zh) as never,
              locale: "zh",
              useStore: <R,>(selector: (s: typeof state) => R): R => selector(state),
              actions: { setMirror: vi.fn(), setChannel: vi.fn() },
              updater,
              currentVersion: "1.0.0",
              defaultChannel: "stable",
              isNative: () => true,
              onPresentUpdate: vi.fn(),
              promptPwaInstall: async () => undefined,
              useInstallState: () => ({ deferredPrompt: null, installed: false, isIos: false }),
            } as unknown as ComponentProps<typeof UpdaterAboutSection>)}
          />
        </DialogScopeProvider>
      )
      await clickNode(findButton(dom.container, "检查更新"))
      expect(findButton(dom.container, "恢复内置版本")).toBeDefined()

      // Opening confirmation does not reset anything yet; cancelling is a no-op.
      const rb = findButton(dom.container, "恢复内置版本")!
      await clickNode(rb)
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20))
      })
      expect(
        dom.container.findAll((n) => n.attributes.has("data-updater-reset-dialog"))
      ).toHaveLength(1)
      expect(resetToBuiltin).not.toHaveBeenCalled()
      await clickNode(findButton(dom.container, "取消"))
      expect(resetToBuiltin).not.toHaveBeenCalled()

      // Confirm success -> toast.success mentions restart.
      await clickNode(findButton(dom.container, "恢复内置版本"))
      const confirmBtn = dom.container.findAll((n) =>
        n.attributes.has("data-updater-reset-confirm")
      )[0]
      await clickNode(confirmBtn)
      expect(resetToBuiltin).toHaveBeenCalledTimes(1)
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith("已恢复内置版本，重启应用后生效")

      // Confirm failure -> toast.error, never swallowed silently.
      await clickNode(findButton(dom.container, "检查更新"))
      await clickNode(findButton(dom.container, "恢复内置版本"))
      const confirmBtnAgain = dom.container.findAll((n) =>
        n.attributes.has("data-updater-reset-confirm")
      )[0]
      await clickNode(confirmBtnAgain)
      expect(resetToBuiltin).toHaveBeenCalledTimes(2)
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith("恢复内置版本失败，请稍后重试")
    } finally {
      await dom.unmount()
    }
  })
})
