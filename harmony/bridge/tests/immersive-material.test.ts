import { afterEach, describe, expect, it, vi } from "vitest"
import { registerNativeHostBridge, WEB_HOST_BRIDGE, type NativeCapabilityEvent } from "@orahako/sdk"
import { createMaterialClient, MATERIAL } from "../../material-sdk/client"

afterEach(() => registerNativeHostBridge(null))

function fixture() {
  const listeners = new Set<(e: NativeCapabilityEvent) => void>()
  registerNativeHostBridge({
    platform: "harmony",
    isNative: true,
    capabilities: {
      ...WEB_HOST_BRIDGE.capabilities,
      async addEventListener(fn) {
        listeners.add(fn)
        return {
          async remove() {
            listeners.delete(fn)
          },
        }
      },
    },
  })
  const invoke = vi.fn()
  const capabilities = {
    list: () => [],
    has: (id: string) => id === MATERIAL,
    invoke,
    acquire: vi.fn(),
  }
  const client = createMaterialClient({ platform: "harmony", capabilities })!
  function emit(id: string, event: string, value = 1, key = "") {
    for (const fn of listeners)
      fn({ capabilityId: "native.immersive-material", event, data: { id, value, key } })
  }
  return { capabilities, client, listeners, invoke, emit }
}

const spec = { kind: "toggle", labels: ["Test"], value: 0 } as const

describe("Harmony material plugin lifecycle", () => {
  it("requires both HarmonyOS and an advertised capability", () => {
    const { capabilities } = fixture()
    for (const platform of ["web", "android", "ios", "desktop"]) {
      expect(createMaterialClient({ platform, capabilities })).toBeUndefined()
    }
    expect(
      createMaterialClient({
        platform: "harmony",
        capabilities: { ...capabilities, has: () => false },
      })
    ).toBeUndefined()
  })

  it("routes only matching events and releases mounted controls once", async () => {
    const { client, listeners, invoke, emit } = fixture()
    invoke.mockResolvedValue({ index: 0 })
    const render = vi.fn(),
      ready = vi.fn(),
      change = vi.fn()
    const view = client.mount(spec, render, ready, change, vi.fn())
    await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
    const id = render.mock.calls[0][0]
    emit("other", "change")
    emit(id, "ready")
    expect(ready).toHaveBeenCalledOnce()
    expect(change).not.toHaveBeenCalled()
    emit(id, "change")
    view.setValue(1)
    expect(invoke).toHaveBeenLastCalledWith(
      MATERIAL,
      "updateView",
      expect.objectContaining({ id, value: 1 })
    )
    view.close()
    client.dispose()
    emit(id, "change")
    expect(change).toHaveBeenCalledExactlyOnceWith(1, "")
    expect(listeners.size).toBe(0)
    expect(invoke).toHaveBeenCalledTimes(3)
    expect(invoke).toHaveBeenLastCalledWith(MATERIAL, "releaseView", {
      id,
      releaseKey: invoke.mock.calls[0][2].releaseKey,
    })
  })

  it("updates the same ArkUI surface and routes the selected child's event", async () => {
    const { client, invoke, emit } = fixture()
    invoke.mockResolvedValue({ index: 0 })
    const render = vi.fn()
    const change = vi.fn()
    const tree = { type: "Button", key: "save", text: "Save" } as const
    const control = client.mount({ ...spec, kind: "arkui", tree }, render, vi.fn(), change, vi.fn())
    await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
    const id = render.mock.calls[0][0]
    emit(id, "change", 1, "save")
    expect(change).toHaveBeenCalledWith(1, "save")
    const updated = { ...tree, text: "Saved" }
    control.setValue(0, updated)
    expect(invoke).toHaveBeenLastCalledWith(
      MATERIAL,
      "updateView",
      expect.objectContaining({ id, tree: updated })
    )
    control.close()
    emit(id, "change", 1, "save")
    expect(change).toHaveBeenCalledOnce()
  })

  it("releases a late create response without rendering after unload", async () => {
    const { client, listeners, invoke } = fixture()
    const pending = Promise.withResolvers<void>()
    invoke.mockResolvedValue({ index: 0 }).mockReturnValueOnce(pending.promise)
    const render = vi.fn()
    client.mount(spec, render, vi.fn(), vi.fn(), vi.fn())
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce())
    client.dispose()
    pending.resolve()
    await pending.promise
    expect(render).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
    expect(invoke.mock.calls[1][1]).toBe("releaseView")
  })

  it("removes listeners and falls back after a rejected view request", async () => {
    const { client, listeners, invoke } = fixture()
    invoke.mockRejectedValueOnce(new Error("timeout")).mockResolvedValue({ index: 0 })
    const render = vi.fn()
    const fail = vi.fn()
    client.mount(spec, render, vi.fn(), vi.fn(), fail)
    await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce())
    expect(listeners.size).toBe(0)
    expect(render).not.toHaveBeenCalled()
    const { id, releaseKey } = invoke.mock.calls[0][2]
    expect(invoke).toHaveBeenLastCalledWith(MATERIAL, "releaseView", { id, releaseKey })
    client.dispose()
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it("can present another panel after dismissal, cancellation or bridge timeout", async () => {
    const { client, invoke } = fixture()
    const options = { labels: ["Test"] }
    const pending = Promise.withResolvers<{ index: number }>()
    invoke.mockReturnValueOnce(pending.promise).mockResolvedValue({ index: 0 })
    const result = client.showSheet(options)
    await client.dismiss()
    expect(invoke).toHaveBeenLastCalledWith(MATERIAL, "dismiss", { id: invoke.mock.calls[0][2].id })
    pending.resolve({ index: -1 })
    await expect(result).resolves.toBeNull()
    invoke.mockRejectedValueOnce(new Error("timeout"))
    await expect(client.showDialog(options)).rejects.toThrow("timeout")
    expect(invoke).toHaveBeenLastCalledWith(MATERIAL, "dismiss", { id: invoke.mock.calls[2][2].id })
    await expect(client.showMenu(options)).resolves.toBe(0)
    client.dispose()
  })

  it("dismisses an open panel on unload and ignores late selections", async () => {
    const { client, invoke } = fixture()
    const pending = Promise.withResolvers<{ index: number }>()
    invoke.mockResolvedValue({ index: 0 }).mockReturnValueOnce(pending.promise)
    const result = client.showMenu({ labels: ["Test"] })
    await expect(client.showDialog({ labels: ["Test"] })).rejects.toThrow()
    client.dispose()
    expect(invoke).toHaveBeenLastCalledWith(MATERIAL, "dismiss", { id: invoke.mock.calls[0][2].id })
    pending.resolve({ index: 0 })
    await expect(result).resolves.toBeNull()
  })
})
