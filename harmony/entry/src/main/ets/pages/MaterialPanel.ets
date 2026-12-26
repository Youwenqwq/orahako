import { MaterialSpec } from '../bridge/capabilities/ImmersiveMaterialCapability'

@CustomDialog
struct MaterialDialog {
  controller?: CustomDialogController
  @Require @Prop spec: MaterialSpec
  choose: (index: number) => void = () => {}

  build() {
    Column({ space: 14 }) {
      Text(this.spec.title).fontSize(20).fontWeight(FontWeight.Medium)
      if (this.spec.message) {
        Text(this.spec.message).fontSize(16).maxLines(8).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      ForEach(this.spec.labels, (label: string, index: number) => {
        Button(label).width('100%').onClick(() => this.choose(index))
      })
    }.padding(20).width('100%')
  }
}

@Component
export struct MaterialPanel {
  @Require @Prop spec: MaterialSpec
  finish: (id: string, index: number) => void = () => {}
  @State shown: boolean = false
  private dialog?: CustomDialogController
  private choice: number = -1

  aboutToAppear(): void {
    if (this.spec.kind === 'showDialog') {
      this.dialog = new CustomDialogController({
        builder: MaterialDialog({ spec: this.spec, choose: (index: number) => {
          this.choice = index
          this.dialog?.close()
        } }),
        systemMaterial: this.spec.material(),
        onDidDisappear: () => this.finish(this.spec.id, this.choice)
      })
      this.dialog.open()
    } else {
      this.shown = true
    }
  }

  aboutToDisappear(): void {
    this.shown = false
    this.dialog?.close()
    this.dialog = undefined
  }

  private items(): MenuElement[] {
    return this.spec.labels.map((label: string, i: number): MenuElement => {
      return { value: label, action: () => { this.choice = i } }
    })
  }

  @Builder
  sheetContent() {
    Column({ space: 12 }) {
      Text(this.spec.title).fontSize(20).fontWeight(FontWeight.Medium)
      if (this.spec.message) {
        Text(this.spec.message).fontSize(16)
      }
      ForEach(this.spec.labels, (label: string, index: number) => {
        Button(label).width('100%').onClick(() => {
          this.choice = index
          this.shown = false
        })
      })
    }.width('100%').padding(24)
  }

  build() {
    if (this.spec.kind === 'showMenu') {
      Row().width(1).height(1)
        .bindMenu(this.shown, this.items(), {
          systemMaterial: this.spec.material(),
          onDisappear: () => this.finish(this.spec.id, this.choice)
        })
    } else if (this.spec.kind === 'showSheet') {
      Row().width(1).height(1)
        .bindSheet(this.shown, this.sheetContent(), {
          height: SheetSize.FIT_CONTENT,
          systemMaterial: this.spec.material(),
          onDisappear: () => this.finish(this.spec.id, this.choice)
        })
    } else {
      Row().width(1).height(1)
    }
  }
}
