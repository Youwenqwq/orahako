import { isValidElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { KernelRecovery } from "../src/recovery-views"

function findElementByAttr(
  node: ReactNode,
  attr: string
): ReactElement<Record<string, unknown>> | undefined {
  if (!isValidElement<Record<string, unknown>>(node)) return undefined
  if (attr in node.props) return node
  const children = node.props.children as ReactNode | undefined
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findElementByAttr(child, attr)
      if (found) return found
    }
    return undefined
  }
  return findElementByAttr(children, attr)
}

describe("KernelRecovery", () => {
  it("shows gentle recovery guidance without clear-site-data advice and folds technical details", () => {
    const html = renderToStaticMarkup(
      <KernelRecovery message="TypeError: Failed to fetch chunk 404" onEnterSafeMode={() => {}} />
    )
    expect(html).not.toContain("清除站点数据")
    expect(html).toContain("安全模式")
    expect(html).toContain("技术详情")
    expect(html).toContain("<details")
    expect(html).toContain("TypeError: Failed to fetch chunk 404")
    expect(html).toContain("data-kernel-safe-mode")
  })

  it("invokes onEnterSafeMode from the safe-mode button and omits it when not provided", () => {
    const onEnterSafeMode = vi.fn()
    const tree = KernelRecovery({ onEnterSafeMode }) as ReactElement
    const safeButton = findElementByAttr(tree, "data-kernel-safe-mode")
    expect(safeButton).toBeDefined()
    ;(safeButton!.props.onClick as () => void)()
    expect(onEnterSafeMode).toHaveBeenCalledTimes(1)

    const treeWithout = KernelRecovery({}) as ReactElement
    expect(findElementByAttr(treeWithout, "data-kernel-safe-mode")).toBeUndefined()
  })
})
