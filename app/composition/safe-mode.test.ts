import { nextPluginBootState } from "@orahako/kernel"
import { afterEach, describe, expect, it, vi } from "vitest"
import { armSafeModeAndReload } from "./safe-mode"

describe("armSafeModeAndReload", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("writes a kernel-compatible safe-mode marker to localStorage before reloading", () => {
    const entries = new Map<string, string>()
    const setItem = vi.fn((key: string, value: string) => {
      entries.set(key, value)
    })
    const reload = vi.fn()
    vi.stubGlobal("window", {
      localStorage: { getItem: (key: string) => entries.get(key) ?? null, setItem },
      location: { reload },
    })

    armSafeModeAndReload("build-123")

    expect(reload).toHaveBeenCalledTimes(1)
    const raw = entries.get("orahako-plugin-recovery")
    expect(raw).toBeDefined()
    const parsed = JSON.parse(raw!)
    expect(nextPluginBootState(parsed, "build-123").safeMode).toBe(true)
    // Entry must already be persisted before reload runs.
    expect(setItem.mock.invocationCallOrder[0]!).toBeLessThan(reload.mock.invocationCallOrder[0]!)
  })

  it("still reloads when localStorage throws (e.g. restricted WebView storage)", () => {
    const reload = vi.fn()
    vi.stubGlobal("window", {
      localStorage: {
        setItem: () => {
          throw new Error("SecurityError")
        },
      },
      location: { reload },
    })

    expect(() => armSafeModeAndReload()).not.toThrow()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
