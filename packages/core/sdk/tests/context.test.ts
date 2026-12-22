import { afterEach, describe, expect, it, vi } from "vitest"
import { CONTEXT_INTERNALS, CONTEXT_PIPELINE, Context } from "@orahako/sdk"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Context lifecycle guards and callback isolation", () => {
  it("ignores set() after dispose while still cleaning up its own services on disposal", async () => {
    const root = new Context()
    const childA = root[CONTEXT_INTERNALS].createChildScope()
    childA.set("shared.value", { generation: 1 })
    expect(root.get("shared.value")).toEqual({ generation: 1 })

    childA[CONTEXT_INTERNALS].disposeScope()
    expect(root.get("shared.value")).toBeUndefined()

    const childB = root[CONTEXT_INTERNALS].createChildScope()
    childB.set("shared.value", { generation: 2 })

    // Late continuation from the disposed scope A must neither overwrite nor delete.
    expect(() => childA.set("shared.value", { generation: 99 })).not.toThrow()
    expect(() => childA.set("shared.value", undefined)).not.toThrow()
    expect(root.get("shared.value")).toEqual({ generation: 2 })
    await root.stop()
  })

  it("forbids non-root deletion of another owner's service while allowing root removal", async () => {
    const root = new Context()
    const owner = root[CONTEXT_INTERNALS].createChildScope()
    const stranger = root[CONTEXT_INTERNALS].createChildScope()

    owner.set("owned.service", "owner-value")
    stranger.set("owned.service", undefined)
    expect(root.get("owned.service")).toBe("owner-value")

    root.set("owned.service", undefined)
    expect(root.get("owned.service")).toBeUndefined()
    await root.stop()
  })

  it("isolates throwing event listeners and service observers without propagating to callers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const root = new Context()
    const secondListener = vi.fn()
    root.on("test/event", () => {
      throw new Error("listener failed")
    })
    root.on("test/event", secondListener)

    expect(() => root.emit("test/event", "payload")).not.toThrow()
    expect(secondListener).toHaveBeenCalledWith("payload")

    const observerCalls: Array<[string, unknown, unknown]> = []
    const unsubscribeThrowingObserver = root[CONTEXT_INTERNALS].observeServices(() => {
      throw new Error("observer failed")
    })
    const unsubscribeRecordingObserver = root[CONTEXT_INTERNALS].observeServices(
      (name, next, prev) => {
        observerCalls.push([name, next, prev])
      }
    )

    expect(() => root.set("observed.service", { ok: true })).not.toThrow()
    expect(() => root.set("observed.service", undefined)).not.toThrow()
    expect(observerCalls).toEqual([
      ["observed.service", { ok: true }, undefined],
      ["observed.service", undefined, { ok: true }],
    ])

    unsubscribeThrowingObserver()
    unsubscribeRecordingObserver()
    await root.stop()

    secondListener.mockClear()
    root.emit("test/event", "after-dispose")
    expect(secondListener).not.toHaveBeenCalled()
  })

  it("skips CONTEXT_PIPELINE listeners once the context is disposed", async () => {
    const root = new Context()
    const pipelineListener = vi.fn((value: number) => value + 1)
    root.on("test/waterfall", pipelineListener)

    await expect(root[CONTEXT_PIPELINE]("test/waterfall", 1)).resolves.toBe(2)
    expect(pipelineListener).toHaveBeenCalledOnce()

    await root.stop()
    await expect(root[CONTEXT_PIPELINE]("test/waterfall", 5)).resolves.toBe(5)
    expect(pipelineListener).toHaveBeenCalledOnce()
  })
})
