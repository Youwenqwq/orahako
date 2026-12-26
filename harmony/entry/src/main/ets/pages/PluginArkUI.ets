import { deviceInfo } from '@kit.BasicServicesKit'
import { ArkNode } from '../bridge/capabilities/ArkUITree'
import { MaterialSpec } from '../bridge/capabilities/ImmersiveMaterialCapability'

// Compile new ArkTS components here alongside their ArkNode schema. The bridge
// owns the surface, lifecycle and event delivery, not the plugin's layout.
@Component
export struct PluginArkUI {
  @Require @Prop node: ArkNode
  @Require @Prop spec: MaterialSpec
  emit: (key: string, value: number) => void = () => {}

  @Builder
  childrenContent() {
    ForEach(this.node.children, (child: ArkNode) => {
      PluginArkUI({ node: child, spec: this.spec, emit: this.emit })
    }, (child: ArkNode) => JSON.stringify(child))
  }

  build() {
    if (deviceInfo.apiAvailable('26.0.0')) {
      if (this.node.type === 'Row') {
        Row({ space: this.node.space }) {
          this.childrenContent()
        }.width(this.node.width).height(this.node.height).padding(this.node.padding)
          .borderRadius(this.node.radius).enabled(this.node.enabled)
          .systemMaterial(this.node.systemMaterial ? this.spec.material() : undefined)
      } else if (this.node.type === 'Column') {
        Column({ space: this.node.space }) {
          this.childrenContent()
        }.width(this.node.width).height(this.node.height).padding(this.node.padding)
          .borderRadius(this.node.radius).enabled(this.node.enabled)
          .systemMaterial(this.node.systemMaterial ? this.spec.material() : undefined)
      } else if (this.node.type === 'Stack') {
        Stack() {
          this.childrenContent()
        }.width(this.node.width).height(this.node.height).padding(this.node.padding)
          .borderRadius(this.node.radius).enabled(this.node.enabled)
          .systemMaterial(this.node.systemMaterial ? this.spec.material() : undefined)
      } else if (this.node.type === 'Text') {
        Text(this.node.text).fontSize(this.node.fontSize)
          .fontColor(this.node.fontColor ?? (this.spec.dark ? '#F1F3F5' : '#191919'))
          .width(this.node.width).height(this.node.height)
      } else if (this.node.type === 'Button') {
        Button(this.node.text).fontSize(this.node.fontSize)
          .fontColor(this.node.fontColor ?? Color.White)
          .width(this.node.width).height(this.node.height).enabled(this.node.enabled)
          .systemMaterial(this.node.systemMaterial ? this.spec.material() : undefined)
          .onClick(() => this.emit(this.node.key, 1))
      } else if (this.node.type === 'Progress') {
        Progress({ value: this.node.value, total: 100, type: ProgressType.Linear })
          .width(this.node.width).height(this.node.height)
      } else if (this.node.type === 'Toggle') {
        Toggle({ type: ToggleType.Switch, isOn: this.node.value === 1 })
          .width(this.node.width).height(this.node.height).enabled(this.node.enabled)
          .systemMaterial(this.node.systemMaterial ? this.spec.material() : undefined)
          .accessibilityText(this.node.text)
          .onChange((checked: boolean) => this.emit(this.node.key, checked ? 1 : 0))
      } else if (this.node.type === 'Slider') {
        Slider({ value: this.node.value, min: 0, max: 100, step: 1 })
          .width(this.node.width).height(this.node.height).enabled(this.node.enabled)
          .systemMaterial(this.node.systemMaterial ? this.spec.material() : undefined)
          .accessibilityText(this.node.text)
          .onChange((value: number, mode: SliderChangeMode) => {
            if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) this.emit(this.node.key, Math.round(value))
          })
      }
    }
  }
}
