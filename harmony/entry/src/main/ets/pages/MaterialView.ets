import { deviceInfo } from '@kit.BasicServicesKit'
import { BuilderNode, FrameNode, NodeController, NodeRenderType, UIContext } from '@kit.ArkUI'
import { MaterialSpec } from '../bridge/capabilities/ImmersiveMaterialCapability'
import { PluginArkUI } from './PluginArkUI'
import { NativeState } from '../bridge/NativeState'

class ViewData {
  public id: string
  public value: number
  public key: string
  constructor(id: string, value: number, key: string = '') {
    this.key = key
    this.id = id
    this.value = value
  }
}

class ViewEvent {
  capabilityId: string = 'native.immersive-material'
  public event: string
  public data: ViewData
  constructor(event: string, data: ViewData) {
    this.event = event
    this.data = data
  }
}

@Component
export struct FloatingTabs {
  @Require @Prop spec: MaterialSpec

  build() {
    WithTheme({ colorMode: this.spec.dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
      Control({ params: new Params(this.spec, '100%', 86 + NativeState.safeArea.bottom) })
    }
  }
}

class Params {
  public spec: MaterialSpec
  public width: Length
  public height: number
  constructor(spec: MaterialSpec, width: Length, height: number) {
    this.spec = spec
    this.width = width
    this.height = height
  }
}

@Component
struct Control {
  @Prop params: Params

  private send(value: number, key: string = ''): void {
    NativeState.dispatch('capabilityEvent', new ViewEvent('change', new ViewData(this.params.spec.id, value, key)))
  }

  private options(): SelectOption[] {
    return this.params.spec.labels.map((label: string): SelectOption => {
      return { value: label }
    })
  }

  @Builder
  menuContent() {
    Menu() {
      ForEach(this.params.spec.labels, (label: string, index: number) => {
        MenuItem({ content: label }).contentFontColor(this.foreground()).onClick(() => this.send(index))
      })
    }
  }

  private icon(label: string): Resource {
    if (/总览|主页|首页|home|overview/i.test(label)) return $r('sys.symbol.house_fill')
    if (/日程|课表|schedule|calendar/i.test(label)) return $r('sys.symbol.calendar')
    if (/我的|个人|profile|^me$/i.test(label)) return $r('sys.symbol.person_fill')
    if (/成绩|grade/i.test(label)) return $r('sys.symbol.graduationcap_fill')
    if (/设置|setting/i.test(label)) return $r('sys.symbol.gearshape')
    return $r('sys.symbol.grid')
  }

  private foreground(selected: boolean = false): string {
    if (selected) return this.params.spec.dark ? '#5291FF' : '#0A59F7'
    return this.params.spec.dark ? '#F1F3F5' : '#191919'
  }

  @Builder
  tab(label: string, index: number) {
    Column({ space: 1 }) {
      SymbolGlyph(this.icon(label)).fontSize(22)
        .fontColor([this.foreground(index === this.params.spec.value)])
      Text(label).fontSize(11).maxLines(1)
        .fontColor(this.foreground(index === this.params.spec.value))
    }.justifyContent(FlexAlign.Center).height(48)
  }

  @Builder
  titleButton() {
    Row() {
      if (deviceInfo.apiAvailable('26.0.0')) {
        if (this.params.spec.kind === 'back') {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.chevron_backward')).fontSize(20).fontColor([this.foreground()])
          }.width(34).height(34).systemMaterial(this.params.spec.material())
            .accessibilityText(this.params.spec.labels[0]).onClick(() => this.send(0))
        } else {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.ellipsis_circle')).fontSize(20).fontColor([this.foreground()])
          }.width(34).height(34).systemMaterial(this.params.spec.material())
            .accessibilityText(this.params.spec.labels[0])
            .bindMenu(this.menuContent(), { systemMaterial: this.params.spec.material() })
        }
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }

  @Builder
  contents() {
    if (deviceInfo.apiAvailable('26.0.0')) {
      if (this.params.spec.tree) {
        PluginArkUI({ node: this.params.spec.tree, spec: this.params.spec,
          emit: (key: string, value: number) => this.send(value, key) })
      } else if (this.params.spec.kind === 'toggle') {
        Toggle({ type: ToggleType.Switch, isOn: this.params.spec.value === 1 })
          .systemMaterial(this.params.spec.material()).accessibilityText(this.params.spec.labels[0])
          .onChange((value: boolean) => this.send(value ? 1 : 0))
      } else if (this.params.spec.kind === 'slider') {
        Slider({ min: 0, max: 100, step: 1, value: this.params.spec.value })
          .width('100%').systemMaterial(this.params.spec.material()).accessibilityText(this.params.spec.labels[0])
          .onChange((value: number, mode: SliderChangeMode) => {
            if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) this.send(Math.round(value))
          })
      } else if (this.params.spec.kind === 'select') {
        Select(this.options()).fontColor(this.foreground())
          .optionFontColor(this.foreground()).selectedOptionFontColor(this.foreground(true))
          .selected(this.params.spec.value).value(this.params.spec.labels[this.params.spec.value])
          .systemMaterial(this.params.spec.material()).menuSystemMaterial(this.params.spec.material())
          .onSelect((index: number) => this.send(index))
      } else if (this.params.spec.kind === 'tabs') {
        Tabs({ index: Math.max(0, this.params.spec.value) }) {
          ForEach(this.params.spec.labels, (label: string, index: number) => {
            TabContent() {}.tabBar(this.tab(label, index))
          })
        }.barPosition(BarPosition.End).vertical(false).barOverlap(true).scrollable(false)
          .barHeight(54).barFloatingStyle({
            barSideMargin: 24,
            barBottomMargin: this.params.spec.floating ? NativeState.safeArea.bottom + 6 : 5,
            systemMaterial: this.params.spec.material()
          })
          .width('100%').height('100%').onTabBarClick((index: number) => this.send(index))
      }
    }
  }

  build() {
    Stack() {
      if (this.params.spec.kind === 'back' || this.params.spec.kind === 'menu') {
        Navigation() {}
          .mode(NavigationMode.Stack).hideBackButton(true).titleMode(NavigationTitleMode.Mini)
          .title({ builder: this.titleButton, height: this.params.height })
          .width('100%').height('100%')
      } else {
        WithTheme({ colorMode: this.params.spec.dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
          this.contents()
        }
      }
    }.width(this.params.width).height(this.params.height)
      .onAppear(() => NativeState.dispatch('capabilityEvent', new ViewEvent('ready', new ViewData(this.params.spec.id, 0))))
  }
}

@Builder
function materialControl(params: Params) {
  Control({ params: params })
}

export class MaterialNode extends NodeController {
  private root?: BuilderNode<[Params]>
  private closed: boolean = false
  public spec: MaterialSpec
  public embedId: string
  private surface: string
  private width: number
  private height: number
  constructor(spec: MaterialSpec, embedId: string, surface: string,
    width: number, height: number) {
    super()
    this.spec = spec
    this.embedId = embedId
    this.surface = surface
    this.width = width
    this.height = height
  }

  makeNode(context: UIContext): FrameNode | null {
    if (this.closed) return null
    if (!this.root) {
      this.root = new BuilderNode<[Params]>(context, { surfaceId: this.surface, type: NodeRenderType.RENDER_TYPE_TEXTURE })
      this.root.build(wrapBuilder(materialControl), new Params(this.spec, this.width, this.height))
    }
    return this.root.getFrameNode()
  }

  update(spec: MaterialSpec): void {
    this.spec = spec
    this.root?.update(new Params(spec, this.width, this.height))
  }

  resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return
    this.width = width
    this.height = height
    this.root?.update(new Params(this.spec, width, height))
  }

  touch(event?: TouchEvent): boolean {
    return event !== undefined && (this.root?.postTouchEvent(event) ?? false)
  }

  close(): void {
    this.closed = true
    this.root?.dispose()
    this.root = undefined
  }
}
