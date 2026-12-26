// The host compiles the component set. ZIP plugins supply only declarative data.
export const ARK_COMPONENTS = ['Column', 'Row', 'Stack', 'Text', 'Button', 'Toggle', 'Slider', 'Progress']

function numberField(data: Record<string, Object>, key: string, max: number, fallback: number): number {
  const value = data[key]
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw new Error('Invalid ArkUI ' + key)
  }
  return value
}

function lengthField(data: Record<string, Object>, key: string): Length | undefined {
  if (data[key] === undefined) return undefined
  if (data[key] === '100%') return '100%'
  return numberField(data, key, 2048, 0)
}

export class ArkNode {
  type: string
  key: string
  text: string
  value: number
  width?: Length
  height?: Length
  space: number
  padding: number
  radius: number
  fontSize: number
  fontColor?: string
  enabled: boolean
  systemMaterial: boolean
  children: ArkNode[] = []

  constructor(raw: Object, keys: Set<string> = new Set(), depth: number = 0) {
    if (!raw || typeof raw !== 'object' || depth >= 8 || keys.size >= 64) throw new Error('Invalid ArkUI tree')
    const data = raw as Record<string, Object>
    const type = data['type']
    const key = data['key']
    if (typeof type !== 'string' || !ARK_COMPONENTS.includes(type)) throw new Error('Unknown ArkUI component')
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.-]{1,48}$/.test(key) || keys.has(key)) {
      throw new Error('Invalid or duplicate ArkUI node key')
    }
    keys.add(key)
    this.type = type
    this.key = key
    const label = data['text'] ?? ''
    if (typeof label !== 'string' || label.length > 256) throw new Error('Invalid ArkUI text')
    this.text = label
    this.value = numberField(data, 'value', type === 'Toggle' ? 1 : 100, 0)
    this.width = lengthField(data, 'width')
    this.height = lengthField(data, 'height')
    this.space = numberField(data, 'space', 128, 0)
    this.padding = numberField(data, 'padding', 128, 0)
    this.radius = numberField(data, 'radius', 512, 0)
    this.fontSize = numberField(data, 'fontSize', 96, 16)
    const color = data['fontColor']
    if (color !== undefined) {
      if (typeof color !== 'string' || !/^#([a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/.test(color)) {
        throw new Error('Invalid ArkUI font color')
      }
      this.fontColor = color
    }
    this.enabled = data['enabled'] !== false
    this.systemMaterial = data['systemMaterial'] === true
    const children = data['children']
    if (children !== undefined) {
      if (!Array.isArray(children) || !['Column', 'Row', 'Stack'].includes(type)) {
        throw new Error('Invalid ArkUI children')
      }
      for (let i = 0; i < children.length; i++) {
        this.children.push(new ArkNode(children[i], keys, depth + 1))
      }
    }
  }
}
