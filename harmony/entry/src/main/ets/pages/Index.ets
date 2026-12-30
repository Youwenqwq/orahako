import { common, Want } from '@kit.AbilityKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { resourceManager } from '@kit.LocalizationKit'
import { webview } from '@kit.ArkWeb'
import { fileIo, picker } from '@kit.CoreFileKit'
import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { util } from '@kit.ArkTS'
import { HarmonyHostProxy } from '../bridge/HarmonyHostProxy'
import { BackButtonEvent, NativeState } from '../bridge/NativeState'
import { MaterialPanel } from './MaterialPanel'
import { FloatingTabs, MaterialNode } from './MaterialView'
import { MaterialSpec } from '../bridge/capabilities/ImmersiveMaterialCapability'
import { WebDownloadHandler } from '../bridge/WebDownloadHandler'

const APP_ORIGIN = 'https://localhost/'
const MEDIA_PREFIX = '__orahako_media__/'
const bridgeBase64 = new util.Base64Helper()

function createBridgeToken(): string {
  return bridgeBase64.encodeToStringSync(cryptoFramework.createRandom().generateRandomSync(24).data)
}

@Entry
@Component
struct Index {
  private readonly controller: webview.WebviewController = new webview.WebviewController()
  private readonly context: common.UIAbilityContext = NativeState.abilityContext ??
    this.getUIContext().getHostContext() as common.UIAbilityContext
  private readonly bridgeToken: string = createBridgeToken()
  private readonly proxy: HarmonyHostProxy = new HarmonyHostProxy(this.context, this.bridgeToken)
  private readonly materials = this.proxy.capabilities.material
  private nodes: Map<string, MaterialNode> = new Map()
  @State private floating: MaterialSpec | null = null
  @State private panel: MaterialSpec[] = []
  @State private embedded: string[] = []
  @State private frames: Map<string, Position> = new Map()
  @State private sizes: Map<string, SizeOptions> = new Map()
  private readonly downloadHandler: WebDownloadHandler = new WebDownloadHandler(this.context)
  private readonly schemeHandler: webview.WebSchemeHandler = new webview.WebSchemeHandler()
  private bridgeScripts: Array<ScriptItem> = []
  private readonly mimeTypes: Map<string, string> = new Map([
    ['html', 'text/html'],
    ['js', 'text/javascript'],
    ['mjs', 'text/javascript'],
    ['css', 'text/css'],
    ['json', 'application/json'],
    ['svg', 'image/svg+xml'],
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
    ['woff2', 'font/woff2'],
    ['ico', 'image/x-icon'],
    ['txt', 'text/plain'],
    ['webmanifest', 'application/manifest+json'],
  ])

  private removeMaterial(id: string): void {
    if (this.floating?.id === id) this.floating = null
    const node = this.nodes.get(id)
    if (!node) return
    this.embedded = this.embedded.filter((key) => key !== id)
    this.frames.delete(id)
    this.sizes.delete(id)
    this.nodes.delete(id)
    node.close()
  }

  private onEmbed(event: NativeEmbedDataInfo): void {
    if (!event.embedId) return
    if (event.status === NativeEmbedStatus.DESTROY) {
      this.nodes.forEach((node, key) => {
        if (node.embedId === event.embedId) this.removeMaterial(key)
      })
      return
    }
    const info = event.info
    if (!info || !info.id || info.type !== 'orahakomaterial') return
    const id = info.id
    const spec = this.materials?.view(id)
    if (!spec || spec.floating) return
    const width = this.getUIContext().px2vp(info.width ?? 0)
    const height = this.getUIContext().px2vp(info.height ?? 0)
    if (width <= 0 || height <= 0) return
    const existing = this.nodes.get(id)
    if (event.status === NativeEmbedStatus.CREATE && event.surfaceId) {
      if (existing) this.removeMaterial(id)
      this.nodes.set(id, new MaterialNode(spec, event.embedId, event.surfaceId, width, height))
    } else if (existing && existing.embedId === event.embedId) {
      existing.resize(width, height)
    } else return
    this.frames.set(id, { x: `${info.position?.x ?? 0}px`, y: `${info.position?.y ?? 0}px` })
    this.sizes.set(id, { width: width, height: height })
    if (!this.embedded.includes(id)) this.embedded.push(id)
  }

  aboutToAppear(): void {
    if (this.materials) {
      this.materials.present = (spec) => { this.panel = spec ? [spec] : [] }
      this.materials.updateView = (spec) => {
        if (spec.floating) this.floating = spec
        else this.nodes.get(spec.id)?.update(spec)
      }
      this.materials.removeView = (id) => this.removeMaterial(id)
    }
    try {
      const bytes = this.context.resourceManager.getRawFileContentSync('orahako-host-bridge.js')
      const template = util.TextDecoder.create('utf-8').decodeToString(bytes)
      const script = template.split('__ORAHAKO_HARMONY_BRIDGE_TOKEN__').join(this.bridgeToken)
      this.bridgeScripts = [{ script, scriptRules: ['https://localhost'] }]
    } catch (error) {
      throw new Error(String(error))
    }
  }

  aboutToDisappear(): void {
    NativeState.controller = null
    this.downloadHandler.dispose()
    this.proxy.dispose()
    try {
      this.controller.deleteJavaScriptRegister('__ORAHAKO_HARMONY_RAW__')
      this.controller.clearWebSchemeHandler()
    } catch {
      // Ignore if controller was already detached.
    }
  }

  onBackPress(): boolean {
    let canGoBack = false
    try {
      canGoBack = this.controller.accessBackward()
    } catch {
      canGoBack = false
    }
    NativeState.dispatch('backButton', new BackButtonEvent(canGoBack))
    return true
  }

  build() {
    Stack() {
      ForEach(this.embedded, (key: string) => {
        NodeContainer(this.nodes.get(key))
          .position(this.frames.get(key))
          .size(this.sizes.get(key))
      }, (key: string) => key)
      Web({ src: '', controller: this.controller })
      .registerNativeEmbedRule('object', 'orahakomaterial')
      .enableNativeEmbedMode(this.materials !== undefined)
      .onNativeEmbedLifecycleChange((event) => this.onEmbed(event))
      .onNativeEmbedGestureEvent((event) => {
        if (this.panel.length > 0) {
          event.result?.setGestureEventResult(true)
          return
        }
        let handled = false
        this.nodes.forEach((node) => {
          if (node.embedId === event.embedId) handled = node.touch(event.touchEvent)
        })
        event.result?.setGestureEventResult(handled)
      })
      .onPageBegin(() => this.materials?.reset())
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(true)
      .fileAccess(false)
      .mixedMode(MixedMode.None)
      .javaScriptOnDocumentStart(this.bridgeScripts)
      .onControllerAttached(() => {
        NativeState.controller = this.controller
        this.controller.setWebSchemeHandler('https', this.createSchemeHandler(this.context.resourceManager))
        this.downloadHandler.attach(this.controller)
        this.controller.registerJavaScriptProxy(this.proxy, '__ORAHAKO_HARMONY_RAW__', ['postCall'], [])
        this.controller.loadUrl(APP_ORIGIN)
      })
      .onPageEnd(() => {
        NativeState.applySafeArea()
      })
      .onOverrideUrlLoading((event) => {
        if (!event) return false
        const targetUrl = event.getRequestUrl()
        if (targetUrl.startsWith(APP_ORIGIN)) return false
        if (targetUrl.startsWith('http://') || targetUrl.startsWith('https://')) {
          const want: Want = { action: 'ohos.want.action.viewData', uri: targetUrl }
          this.context.startAbility(want).catch(() => {})
        }
        return true
      })
      .onShowFileSelector((event) => {
        new picker.DocumentViewPicker(this.context).select()
          .then((uris) => {
            event.result.handleFileList(uris)
          })
          .catch(() => {
            event.result.handleFileList([])
          })
        return true
      })
      .onConsole((event) => {
        if (event) {
          hilog.info(0x0000, 'OrahakoWeb', '%{public}s', event.message.getMessage())
        }
        return false
      })
        .width('100%')
        .height('100%')
      // A release and create can share a frame. Remount for a new handle so onAppear
      // sends ready again, but keep same-handle updates bound to the live spec.
      ForEach(this.floating ? [this.floating.id] : [], (id: string) => {
        if (this.floating && this.floating.id === id) {
          FloatingTabs({ spec: this.floating })
            .position({ bottom: 0, left: 0 })
            .visibility(this.floating.visible ? Visibility.Visible : Visibility.Hidden)
        }
      }, (id: string) => id)
      ForEach(this.panel, (spec: MaterialSpec) => {
        WithTheme({ colorMode: spec.dark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT }) {
          MaterialPanel({ spec: spec, finish: (id: string, index: number) => { this.materials?.finish(id, index) } })
        }
      }, (spec: MaterialSpec) => spec.id)
    }
    .width('100%')
    .height('100%')
  }

  private createSchemeHandler(resources: resourceManager.ResourceManager): webview.WebSchemeHandler {
    this.schemeHandler.onRequestStart((request, resourceHandler): boolean => {
      const url = request.getRequestUrl()
      if (!url.startsWith(APP_ORIGIN)) return false
      this.serve(url.substring(APP_ORIGIN.length), resources, resourceHandler)
      return true
    })
    this.schemeHandler.onRequestStop(() => {})
    return this.schemeHandler
  }

  private serve(rawPath: string, resources: resourceManager.ResourceManager, handler: webview.WebResourceHandler): void {
    const response = new webview.WebSchemeHandlerResponse()
    response.setHeaderByName('X-Content-Type-Options', 'nosniff', true)
    try {
      const withoutQuery = rawPath.split('?')[0].split('#')[0]
      const decoded = decodeURIComponent(withoutQuery)
      if (decoded.split('/').includes('..')) throw new Error('Unsafe resource path')
      let bytes: Uint8Array
      let path: string
      if (decoded.startsWith(MEDIA_PREFIX)) {
        path = decoded.substring(MEDIA_PREFIX.length)
        const file = fileIo.openSync(`${this.context.filesDir}/orahako_media/${path}`, fileIo.OpenMode.READ_ONLY)
        try {
          const buffer = new ArrayBuffer(fileIo.statSync(file.fd).size)
          fileIo.readSync(file.fd, buffer)
          bytes = new Uint8Array(buffer)
        } finally {
          fileIo.closeSync(file)
        }
      } else {
        path = decoded.length === 0 ? 'index.html' : decoded.endsWith('/') ? `${decoded}index.html` : decoded
        const bundleDir = NativeState.webBundleDir
        if (bundleDir !== null) {
          const file = fileIo.openSync(`${bundleDir}/${path}`, fileIo.OpenMode.READ_ONLY)
          try {
            const buffer = new ArrayBuffer(fileIo.statSync(file.fd).size)
            fileIo.readSync(file.fd, buffer)
            bytes = new Uint8Array(buffer)
          } finally {
            fileIo.closeSync(file)
          }
        } else {
          bytes = resources.getRawFileContentSync(`web/${path}`)
        }
      }
      const extension = path.split('.').pop()?.toLowerCase() ?? ''
      response.setStatus(200)
      response.setStatusText('OK')
      response.setMimeType(this.mimeTypes.get(extension) ?? 'application/octet-stream')
      response.setEncoding('utf-8')
      response.setHeaderByName('Cache-Control', 'no-cache', true)
      handler.didReceiveResponse(response)
      if (bytes.byteLength > 0) {
        handler.didReceiveResponseBody(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
      }
      handler.didFinish()
    } catch {
      try {
        response.setStatus(404)
        response.setStatusText('Not Found')
        response.setMimeType('text/plain')
        handler.didReceiveResponse(response)
        handler.didFinish()
      } catch {
        // Ignore if the request was already cancelled or the handler was invalidated.
      }
    }
  }
}
