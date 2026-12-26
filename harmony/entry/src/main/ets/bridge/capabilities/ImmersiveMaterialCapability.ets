import { deviceInfo } from '@kit.BasicServicesKit'
import { ARK_COMPONENTS, ArkNode } from './ArkUITree'
import { uiMaterial } from '@kit.ArkUI'
import { CapabilityDescriptor, NativeCapability, requiredString } from './NativeCapability'

const ID = 'native.immersive-material'
const VIEWS = ['arkui', 'tabs', 'back', 'menu', 'toggle', 'slider', 'select']
const PANELS = ['showMenu', 'showDialog', 'showSheet']

// The entire plugin surface, including plain ArkUI nodes, requires API 26.
// Older devices do not have apiAvailable itself.
function materialLevel(): string | undefined {
  if (deviceInfo.sdkApiVersion < 26) return undefined
  try {
    if (deviceInfo.apiAvailable('26.0.0')) {
      if (!uiMaterial.isImmersiveMaterialSupported() ||
        uiMaterial.getMaterialInfo().state === uiMaterial.MaterialState.DISABLE) return undefined
      const level = uiMaterial.getGlobalMaterialLevel()
      return level === uiMaterial.MaterialLevel.EXQUISITE ? 'exquisite' :
        level === uiMaterial.MaterialLevel.GENTLE ? 'gentle' : 'smooth'
    }
  } catch {
    // A failed probe must not prevent the regular web shell from starting.
    return undefined
  }
  return undefined
}

class Support {
  level: string = materialLevel() ?? 'unavailable'
  supported: boolean = this.level !== 'unavailable'
  controls: string[] = this.supported ? VIEWS.concat(PANELS) : []
  components: string[] = this.supported ? ARK_COMPONENTS : []
}

function checkedId(payload: Record<string, Object>, key: string = 'id'): string {
  const id = requiredString(payload, key)
  if (!/^om[a-f0-9]{32}$/.test(id)) throw new Error('Invalid material handle')
  return id
}

function text(value: Object | undefined, limit: number): string {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > limit) throw new Error('Invalid material text')
  return value
}

export class MaterialSpec {
  dark: boolean = false
  floating: boolean = false
  visible: boolean = true
  tree?: ArkNode
  id: string
  kind: string
  labels: string[] = []
  value: number = 0
  title: string
  message: string
  thickness: number
  shadow: boolean
  invert: boolean
  interactive: boolean
  light: boolean

  constructor(kind: string, payload: Record<string, Object>) {
    this.id = checkedId(payload)
    this.kind = kind
    if (kind === 'arkui') this.tree = new ArkNode(payload['tree'])
    this.floating = kind === 'tabs' && payload['floating'] === true
    this.visible = payload['visible'] !== false
    this.title = text(payload['title'], 80)
    this.message = text(payload['message'], 600)
    const labels = payload['labels']
    if (!Array.isArray(labels) || labels.length < 1 || labels.length > 8) throw new Error('Invalid material items')
    for (let i = 0; i < labels.length; i++) {
      const label = text(labels[i], 48)
      if (!label.trim()) throw new Error('Missing material label')
      this.labels.push(label)
    }
    const value = payload['value']
    if (typeof value === 'number') {
      const max = kind === 'slider' ? 100 : kind === 'toggle' ? 1 : labels.length - 1
      if (!Number.isInteger(value) || value < (kind === 'tabs' ? -1 : 0) || value > max) throw new Error('Invalid material selection')
      this.value = value
    }
    const thickness = payload['thickness']
    this.thickness = typeof thickness === 'number' && Number.isInteger(thickness) && thickness >= 0 && thickness <= 4
      ? thickness : PANELS.includes(kind) ? 3 : 1
    this.shadow = payload['shadow'] !== false
    this.invert = payload['invert'] === true
    this.interactive = payload['interactive'] !== false
    this.light = payload['light'] !== false
  }

  material() {
    if (deviceInfo.apiAvailable('26.0.0')) {
      return new uiMaterial.ImmersiveMaterial({
        style: this.thickness as uiMaterial.ImmersiveStyle, applyShadow: this.shadow,
        materialColor: this.dark && ['back', 'menu', 'select'].includes(this.kind) ? '#66222222' : undefined,
        colorInvert: this.invert, interactive: this.interactive, lightEffect: this.light ? {} : null
      })
    }
    throw new Error('Unsupported material API')
  }
}

class Result {
  index: number
  constructor(index: number) { this.index = index }
}

export class ImmersiveMaterialCapability implements NativeCapability {
  static create(): ImmersiveMaterialCapability | undefined {
    return materialLevel() ? new ImmersiveMaterialCapability() : undefined
  }

  private constructor() {}

  readonly descriptor: CapabilityDescriptor = {
    id: ID, version: 1,
    methods: ['getCapabilities', 'showDialog', 'showMenu', 'showSheet', 'dismiss', 'createView', 'updateView', 'releaseView']
  }
  private views: Map<string, MaterialSpec> = new Map()
  private releaseKeys: Map<string, string> = new Map()
  private active: MaterialSpec | null = null
  private resolve: ((result: Result) => void) | null = null
  private foreground: boolean = true
  private disposed: boolean = false
  private dark: boolean = false

  setDark(dark: boolean): void {
    if (this.dark === dark) return
    this.dark = dark
    this.views.forEach((spec) => {
      spec.dark = dark
      this.updateView(spec)
    })
  }
  present: (spec: MaterialSpec | null) => void = () => {}
  updateView: (spec: MaterialSpec) => void = () => {}
  removeView: (id: string) => void = () => {}

  view(id: string): MaterialSpec | undefined { return this.views.get(id) }

  finish(id: string, index: number = -1): boolean {
    if (!this.active || this.active.id !== id) return false
    this.active = null
    const resolve = this.resolve
    this.resolve = null
    this.present(null)
    resolve?.(new Result(index))
    return true
  }

  onBackground(): void {
    this.foreground = false
    if (this.active) this.finish(this.active.id)
  }

  onForeground(): void { this.foreground = true }

  reset(): void {
    if (this.active) this.finish(this.active.id)
    this.views.forEach((_spec, id) => this.removeView(id))
    this.views.clear()
    this.releaseKeys.clear()
  }

  dispose(): void {
    this.disposed = true
    this.reset()
    this.present = () => {}
    this.updateView = () => {}
    this.removeView = () => {}
  }

  async invoke(method: string, payload: Record<string, Object>): Promise<Object> {
    if (this.disposed) throw new Error('Material host disposed')
    if (method === 'getCapabilities') return new Support()
    const id = checkedId(payload)
    if (method === 'dismiss') return new Result(this.finish(id) ? 0 : -1)
    if (method === 'releaseView') {
      if (this.releaseKeys.get(id) !== checkedId(payload, 'releaseKey')) return new Result(-1)
      this.releaseKeys.delete(id)
      if (this.views.delete(id)) this.removeView(id)
      return new Result(0)
    }
    if (!materialLevel()) throw new Error('Immersive material unavailable')
    if (method === 'updateView') {
      const previous = this.views.get(id)
      if (!previous || this.releaseKeys.get(id) !== checkedId(payload, 'releaseKey')) {
        throw new Error('Unknown material view')
      }
      const spec = new MaterialSpec(previous.kind, payload)
      if (spec.floating !== previous.floating) throw new Error('Cannot change view placement')
      spec.dark = this.dark
      this.views.set(id, spec)
      this.updateView(spec)
      return new Result(0)
    }
    if (method === 'createView') {
      const kind = requiredString(payload, 'kind')
      if (!VIEWS.includes(kind) || this.views.size >= 24 || this.views.has(id)) throw new Error('Invalid material view')
      const key = checkedId(payload, 'releaseKey')
      const spec = new MaterialSpec(kind, payload)
      spec.dark = this.dark
      if (spec.floating) {
        this.views.forEach((view) => {
          if (view.floating) throw new Error('Bottom navigation already mounted')
        })
      }
      this.views.set(id, spec)
      this.releaseKeys.set(id, key)
      if (spec.floating) this.updateView(spec)
      return new Result(0)
    }
    if (!PANELS.includes(method) || this.active || !this.foreground) throw new Error('Material panel unavailable')
    const spec = new MaterialSpec(method, payload)
    spec.dark = this.dark
    this.active = spec
    return new Promise<Result>((resolve) => {
      this.resolve = resolve
      this.present(spec)
    })
  }
}
