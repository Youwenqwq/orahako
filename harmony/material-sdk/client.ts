import { onNativeCapabilityEvent, type PluginNativeService } from "@orahako/sdk"

export const MATERIAL = "native.immersive-material@1"
export interface MaterialOptions {
  /** ultra thin, thin, regular, thick, ultra thick */
  thickness?: 0 | 1 | 2 | 3 | 4
  shadow?: boolean
  invert?: boolean
  interactive?: boolean
  light?: boolean
}
export interface MaterialSupport {
  supported: boolean
  level: "exquisite" | "gentle" | "smooth" | "unavailable"
  controls: readonly string[]
  components: readonly string[]
}
export interface MaterialPanelOptions extends MaterialOptions {
  title?: string
  message?: string
  labels: readonly string[]
}
export type ArkNode = {
  key: string
  width?: number | "100%"
  height?: number | "100%"
} & (
  | {
      type: "Column" | "Row" | "Stack"
      children: readonly ArkNode[]
      space?: number
      padding?: number
      radius?: number
      enabled?: boolean
      systemMaterial?: boolean
    }
  | { type: "Text"; text: string; fontSize?: number; fontColor?: string }
  | {
      type: "Button"
      text: string
      fontSize?: number
      fontColor?: string
      enabled?: boolean
      systemMaterial?: boolean
    }
  | {
      type: "Toggle" | "Slider"
      text: string
      value: number
      enabled?: boolean
      systemMaterial?: boolean
    }
  | { type: "Progress"; value: number }
)

export type MaterialViewOptions = MaterialOptions & {
  value: number
  labels: readonly string[]
} & (
    | { kind: "arkui"; tree: ArkNode; floating?: never }
    | {
        kind: "tabs" | "toggle" | "slider" | "select" | "back" | "menu"
        floating?: boolean
        tree?: never
      }
  )

function handle() {
  return "om" + crypto.randomUUID().replaceAll("-", "")
}

export function createMaterialClient(
  native: Pick<PluginNativeService, "platform" | "capabilities">
) {
  if (native.platform !== "harmony" || !native.capabilities.has(MATERIAL)) return undefined
  const views = new Map<string, () => void>()
  let active: string | undefined
  let disposed = false
  const invoke = <T>(method: string, payload?: Record<string, unknown>) =>
    native.capabilities.invoke<T>(MATERIAL, method, payload)

  async function show(method: string, options: MaterialPanelOptions) {
    if (disposed || active) throw new Error("Material panel unavailable")
    const id = handle()
    active = id
    try {
      const { index } = await invoke<{ index: number }>(method, { ...options, id })
      return disposed || index < 0 ? null : index
    } catch (error) {
      // A bridge timeout must not leave an orphaned modal blocking later calls.
      if (!disposed) void dismiss().catch(() => {})
      throw error
    } finally {
      if (active === id) active = undefined
    }
  }
  async function dismiss() {
    if (active) await invoke("dismiss", { id: active })
  }
  // Subscribe before creating the object. A delayed mount after cleanup must never
  // register a second native view or publish a stale user action.
  function mount(
    options: MaterialViewOptions,
    render: (id: string) => void,
    ready: () => void,
    change: (value: number, key: string) => void,
    fail: () => void
  ) {
    if (disposed) {
      fail()
      return {
        close() {},
        setValue(_value: number, _tree?: ArkNode) {},
        setVisible(_visible: boolean) {},
      }
    }
    const id = handle()
    const releaseKey = handle()
    const remove: Array<() => Promise<void>> = []
    let closed = false
    let created = false
    let current = options.value
    let tree = options.tree
    let visible = true
    function rejectView() {
      if (!closed) {
        close()
        fail()
      }
    }
    function update() {
      if (created)
        void invoke("updateView", {
          ...options,
          tree,
          value: current,
          visible,
          id,
          releaseKey,
        }).catch(rejectView)
    }
    function setValue(value: number, next = tree) {
      if (closed || (current === value && tree === next)) return
      current = value
      tree = next
      update()
    }
    function setVisible(next: boolean) {
      if (closed || visible === next) return
      visible = next
      update()
    }
    function release() {
      void invoke("releaseView", { id, releaseKey }).catch(() => {})
    }
    function close() {
      if (closed) return
      closed = true
      views.delete(id)
      for (const off of remove) void off().catch(() => {})
      if (created) release()
    }
    views.set(id, close)
    async function attach() {
      for (const name of ["ready", "change"]) {
        const listener = await onNativeCapabilityEvent<{ id: string; value: number; key?: string }>(
          "native.immersive-material",
          name,
          (event) => {
            if (!closed && event.id === id) {
              if (name === "ready") ready()
              else change(event.value, event.key ?? "")
            }
          }
        )
        if (closed) {
          await listener.remove()
          return
        }
        remove.push(() => listener.remove())
      }
      try {
        await invoke("createView", { ...options, id, releaseKey })
      } catch (error) {
        // A timeout can lose the reply after ArkUI has reserved a view slot.
        // The release key prevents cleanup from removing another client's view.
        release()
        throw error
      }
      created = true
      if (closed) release()
      else {
        if (current !== options.value || tree !== options.tree || !visible) update()
        render(id)
      }
    }
    void attach().catch(rejectView)
    return { close, setValue, setVisible }
  }
  return {
    getCapabilities: () => invoke<MaterialSupport>("getCapabilities"),
    showDialog: (options: MaterialPanelOptions) => show("showDialog", options),
    showSheet: (options: MaterialPanelOptions) => show("showSheet", options),
    showMenu: (options: MaterialPanelOptions) => show("showMenu", options),
    dismiss,
    mount,
    dispose() {
      if (disposed) return
      disposed = true
      for (const close of views.values()) close()
      void dismiss().catch(() => {})
    },
  }
}
export type MaterialClient = NonNullable<ReturnType<typeof createMaterialClient>>
