import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ClassPeriod, CurrentWeek } from "@orahako/academic-sdk"
import {
  buildCourseColorMap,
  DEFAULT_SCHEDULE_EDITOR_STATE,
  ScheduleMobile,
  ScheduleTablet,
  type ScheduleLabels,
} from "../src"

interface MiniEvent {
  type: string
  key?: string
  target?: MiniNode
  currentTarget?: MiniNode
  bubbles?: boolean
  defaultPrevented: boolean
  propagationStopped: boolean
  preventDefault(): void
  stopPropagation(): void
}

function createMiniEvent(type: string, init: { key?: string; bubbles?: boolean } = {}): MiniEvent {
  return {
    type,
    key: init.key,
    bubbles: init.bubbles ?? true,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      this.propagationStopped = true
    },
  }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  readonly tagName: string
  readonly childNodes: MiniNode[] = []
  readonly attributes = new Map<string, string>()
  readonly style: Record<string, string> = {}
  private readonly listeners = new Map<
    string,
    Array<{ fn: (event: MiniEvent) => void; capture: boolean }>
  >()
  parentNode: MiniNode | null = null
  ownerDocument: MiniNode | null = null
  defaultView: unknown = undefined
  documentElement?: MiniNode
  head?: MiniNode
  body?: MiniNode
  activeElement: MiniNode | null = null
  nodeValue?: string
  namespaceURI = "http://www.w3.org/1999/xhtml"

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.tagName = nodeName.toUpperCase()
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null
  }

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    child.ownerDocument = this.nodeType === 9 ? this : this.ownerDocument
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(child)
    if (child.parentNode) child.parentNode.removeChild(child)
    const index = this.childNodes.indexOf(ref)
    child.parentNode = this
    child.ownerDocument = this.nodeType === 9 ? this : this.ownerDocument
    if (index >= 0) this.childNodes.splice(index, 0, child)
    else this.childNodes.push(child)
    return child
  }

  removeChild(child: MiniNode): MiniNode {
    const index = this.childNodes.indexOf(child)
    if (index >= 0) this.childNodes.splice(index, 1)
    child.parentNode = null
    return child
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  addEventListener(
    type: string,
    fn: (event: MiniEvent) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) ?? []
    list.push({ fn, capture })
    this.listeners.set(type, list)
  }

  removeEventListener(
    type: string,
    fn: (event: MiniEvent) => void,
    options?: boolean | { capture?: boolean }
  ): void {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture)
    const list = this.listeners.get(type)
    if (!list) return
    const index = list.findIndex((item) => item.fn === fn && item.capture === capture)
    if (index >= 0) list.splice(index, 1)
  }

  dispatchEvent(event: MiniEvent): boolean {
    event.target = this
    const chain: MiniNode[] = [this]
    for (let current = this.parentNode; current; current = current.parentNode) {
      chain.push(current)
    }
    for (const node of [...chain].reverse()) {
      if (event.propagationStopped) break
      for (const item of [...(node.listeners.get(event.type) ?? [])]) {
        if (!item.capture) continue
        event.currentTarget = node
        item.fn(event)
      }
    }
    for (const node of chain) {
      if (event.propagationStopped) break
      for (const item of [...(node.listeners.get(event.type) ?? [])]) {
        if (item.capture) continue
        event.currentTarget = node
        item.fn(event)
      }
      if (!event.bubbles) break
    }
    return !event.defaultPrevented
  }

  matchesSelectorPart(part: string): boolean {
    const attrMatches = [...part.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)]
    if (attrMatches.length === 0) return false
    return attrMatches.every(([, attr, val]) =>
      val === undefined ? this.hasAttribute(attr!) : this.getAttribute(attr!) === val
    )
  }

  closest(selector: string): MiniNode | null {
    const parts = selector.split(",").map((s) => s.trim())
    if (parts.some((part) => this.matchesSelectorPart(part))) return this
    for (let current = this.parentNode; current; current = current.parentNode) {
      if (parts.some((part) => current.matchesSelectorPart(part))) return current
    }
    return null
  }

  findFirst(predicate: (node: MiniNode) => boolean): MiniNode | null {
    if (predicate(this)) return this
    for (const child of this.childNodes) {
      const hit = child.findFirst(predicate)
      if (hit) return hit
    }
    return null
  }

  querySelector(): MiniNode | null {
    return null
  }

  createElement(tag: string): MiniNode {
    const node = new MiniNode(1, tag.toUpperCase())
    node.ownerDocument = this
    return node
  }

  createElementNS(ns: string, tag: string): MiniNode {
    const node = new MiniNode(1, tag)
    node.namespaceURI = ns
    node.ownerDocument = this
    return node
  }

  createTextNode(text: string): MiniNode {
    const node = new MiniNode(3, "#text")
    node.nodeValue = text
    node.ownerDocument = this
    return node
  }

  createComment(text: string): MiniNode {
    const node = new MiniNode(8, "#comment")
    node.nodeValue = text
    node.ownerDocument = this
    return node
  }

  set textContent(value: string) {
    this.childNodes.length = 0
    if (value) {
      const text = new MiniNode(3, "#text")
      text.nodeValue = String(value)
      this.appendChild(text)
    }
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ""
    return this.childNodes.map((child) => child.textContent).join("")
  }
}

function mountMiniDom() {
  const g = globalThis as Record<string, unknown>
  const saved = {
    window: g.window,
    document: g.document,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    Node: g.Node,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  }

  const doc = new MiniNode(9, "#document")
  const html = doc.createElement("html")
  const head = doc.createElement("head")
  const body = doc.createElement("body")
  doc.appendChild(html)
  html.appendChild(head)
  html.appendChild(body)
  doc.documentElement = html
  doc.head = head
  doc.body = body
  doc.activeElement = body

  const HTMLIFrameElementStub = class {}
  const win = {
    document: doc,
    location: { href: "http://localhost/" },
    Element: MiniNode,
    HTMLElement: MiniNode,
    HTMLIFrameElement: HTMLIFrameElementStub,
    Node: MiniNode,
    addEventListener: doc.addEventListener.bind(doc),
    removeEventListener: doc.removeEventListener.bind(doc),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  }
  doc.defaultView = win

  g.window = win
  g.document = doc
  g.Element = MiniNode
  g.HTMLElement = MiniNode
  g.Node = MiniNode
  g.IS_REACT_ACT_ENVIRONMENT = true

  const roots: Array<{ root: Root; container: MiniNode }> = []
  return {
    doc,
    render(element: ReactNode): MiniNode {
      const container = doc.createElement("div")
      body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      act(() => {
        root.render(element)
      })
      roots.push({ root, container })
      return container
    },
    cleanup() {
      for (const item of roots.splice(0)) {
        act(() => {
          item.root.unmount()
        })
        item.container.remove()
      }
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete g[key]
        else g[key] = value
      }
    },
  }
}

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
})

const periods: ClassPeriod[] = [
  { section: 1, startTime: "08:00", endTime: "08:45", isInUse: true },
  { section: 2, startTime: "08:55", endTime: "09:40", isInUse: true },
]

const currentWeek: CurrentWeek = {
  week: 1,
  weekday: 1,
  date: "2026-08-31",
  weekStartDate: "2026-08-31",
}

const labels: ScheduleLabels = {
  weekdayShort: ["一", "二", "三", "四", "五", "六", "日"],
  weekdayNames: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
  noData: "本周暂无课程",
  lunchBreak: "午休",
  dinnerBreak: "晚休",
  overlap: "重叠",
  overlapDialogTitle: ({ weekday, section }) => `${weekday} 第${section}节`,
  overlapCourses: ({ count }) => `${count} 门课程`,
  examTag: "考试",
  examTime: "时间",
  examLocation: "地点",
  examSeat: "座位",
  addToCell: "新建课程或日程",
}

const colorMap = buildCourseColorMap([])

function findCell(root: MiniNode, date: string, section: number): MiniNode | null {
  return root.findFirst(
    (node) =>
      node.getAttribute("data-schedule-date") === date &&
      node.getAttribute("data-schedule-section") === String(section)
  )
}

function findArmedButton(root: MiniNode): MiniNode | null {
  return root.findFirst((node) => node.hasAttribute("data-schedule-armed-cell"))
}

describe("two-step empty cell tap in ScheduleMobile and ScheduleTablet", () => {
  it("arms with an overlaid plus button on first click and confirms on second click (tablet)", () => {
    const dom = mountMiniDom()
    cleanups.push(dom.cleanup)
    const onEmptyCellTap = vi.fn()

    const container = dom.render(
      <div>
        <button type="button" data-outside="">
          outside
        </button>
        <ScheduleTablet
          courses={[]}
          colorMap={colorMap}
          periods={periods}
          currentWeekday={1}
          currentWeek={currentWeek}
          weekAnchor={currentWeek}
          selectedWeek={1}
          termStartDate="2026-08-31"
          nowMinutes={500}
          labels={labels}
          showGridWhenEmpty
          onEmptyCellTap={onEmptyCellTap}
        />
      </div>
    )

    const cellA = findCell(container, "2026-08-31", 1)
    const cellB = findCell(container, "2026-09-01", 2)
    const outside = container.findFirst((node) => node.hasAttribute("data-outside"))
    expect(cellA).not.toBeNull()
    expect(cellB).not.toBeNull()
    expect(outside).not.toBeNull()

    // First click arms cell A without opening the create drawer yet
    act(() => {
      cellA!.dispatchEvent(createMiniEvent("click"))
    })
    expect(onEmptyCellTap).not.toHaveBeenCalled()
    expect(findArmedButton(cellA!)).not.toBeNull()
    expect(findArmedButton(cellA!)?.getAttribute("aria-label")).toBe("新建课程或日程")

    // Clicking another empty cell moves the + overlay to cell B
    act(() => {
      cellB!.dispatchEvent(createMiniEvent("pointerdown"))
      cellB!.dispatchEvent(createMiniEvent("click"))
    })
    expect(onEmptyCellTap).not.toHaveBeenCalled()
    expect(findArmedButton(cellA!)).toBeNull()
    const armedB = findArmedButton(cellB!)
    expect(armedB).not.toBeNull()

    // Second click on the + overlay confirms and clears the overlay
    act(() => {
      armedB!.dispatchEvent(createMiniEvent("pointerdown"))
      armedB!.dispatchEvent(createMiniEvent("click"))
    })
    expect(onEmptyCellTap).toHaveBeenCalledTimes(1)
    expect(onEmptyCellTap).toHaveBeenCalledWith({
      week: 1,
      day: 2,
      section: 2,
      date: "2026-09-01",
    })
    expect(findArmedButton(container)).toBeNull()

    // Clicking outside or pressing Escape dismisses the armed overlay
    act(() => {
      cellA!.dispatchEvent(createMiniEvent("click"))
    })
    expect(findArmedButton(cellA!)).not.toBeNull()
    act(() => {
      outside!.dispatchEvent(createMiniEvent("pointerdown"))
    })
    expect(findArmedButton(container)).toBeNull()

    act(() => {
      cellA!.dispatchEvent(createMiniEvent("click"))
    })
    expect(findArmedButton(cellA!)).not.toBeNull()
    act(() => {
      dom.doc.dispatchEvent(createMiniEvent("keydown", { key: "Escape" }))
    })
    expect(findArmedButton(container)).toBeNull()
  })

  it("arms with an overlaid plus button on first click and confirms on second click (mobile)", () => {
    const dom = mountMiniDom()
    cleanups.push(dom.cleanup)
    const onEmptyCellTap = vi.fn()

    const container = dom.render(
      <ScheduleMobile
        courses={[]}
        colorMap={colorMap}
        periods={periods}
        currentWeekday={1}
        currentWeek={currentWeek}
        weekAnchor={currentWeek}
        selectedWeek={1}
        termStartDate="2026-08-31"
        nowMinutes={500}
        labels={labels}
        showGridWhenEmpty
        onEmptyCellTap={onEmptyCellTap}
      />
    )

    const cell = findCell(container, "2026-08-31", 1)
    expect(cell).not.toBeNull()

    act(() => {
      cell!.dispatchEvent(createMiniEvent("click"))
    })
    expect(onEmptyCellTap).not.toHaveBeenCalled()
    const armed = findArmedButton(cell!)
    expect(armed).not.toBeNull()

    act(() => {
      armed!.dispatchEvent(createMiniEvent("pointerdown"))
      armed!.dispatchEvent(createMiniEvent("click"))
    })
    expect(onEmptyCellTap).toHaveBeenCalledTimes(1)
    expect(onEmptyCellTap).toHaveBeenCalledWith({
      week: 1,
      day: 1,
      section: 1,
      date: "2026-08-31",
    })
    expect(findArmedButton(container)).toBeNull()
  })

  it("does not arm empty cells while schedule editor mode is active", () => {
    const dom = mountMiniDom()
    cleanups.push(dom.cleanup)
    const onEmptyCellTap = vi.fn()

    const container = dom.render(
      <ScheduleTablet
        courses={[]}
        colorMap={colorMap}
        periods={periods}
        currentWeekday={1}
        currentWeek={currentWeek}
        weekAnchor={currentWeek}
        selectedWeek={1}
        termStartDate="2026-08-31"
        nowMinutes={500}
        labels={labels}
        showGridWhenEmpty
        editor={{ ...DEFAULT_SCHEDULE_EDITOR_STATE, enabled: true, editing: true }}
        onEmptyCellTap={onEmptyCellTap}
      />
    )

    const cell = findCell(container, "2026-08-31", 1)
    expect(cell).not.toBeNull()
    act(() => {
      cell!.dispatchEvent(createMiniEvent("click"))
    })
    expect(findArmedButton(container)).toBeNull()
    expect(onEmptyCellTap).not.toHaveBeenCalled()
  })
})
