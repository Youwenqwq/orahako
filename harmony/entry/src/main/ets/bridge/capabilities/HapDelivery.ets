import { preferences } from '@kit.ArkData'
import { abilityAccessCtrl, bundleManager, common, wantConstant } from '@kit.AbilityKit'
import { fileIo, fileUri, hash } from '@kit.CoreFileKit'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'
import { rcp } from '@kit.RemoteCommunicationKit'
import { NativeState } from '../NativeState'
import { exportFileWithPicker } from './FileExporter'
import { requiredString } from './NativeCapability'

const CONSENT_KEY = 'hap_installer_detection'
const INSTALLER = 'io.github.houzijun3.hapdebuginstaller'
const HELPER_LINK = 'hapdebuginstaller://fileopen'
const REPOSITORY = 'Youwenqwq/orahako'
const MAX_BYTES = 128 * 1024 * 1024

class InstallerInfo {
  status: string = 'unknown'
  version: string = ''
  builtinVersion: string = ''
  enabled: boolean = false
  permission: string = 'unknown'
  diagnostic: string = ''
}

class DeliveryResult {
  readonly status: string
  readonly message: string

  constructor(status: string, message: string = '') {
    this.status = status
    this.message = message
  }
}

interface ReleaseAsset {
  name: string
  digest: string
  size: number
}

interface Release {
  tag_name: string
  assets: ReleaseAsset[]
}

class HapProgress {
  readonly capabilityId: string = 'native.ota'
  readonly event: string = 'hapProgress'
  readonly data: Record<string, number>
  constructor(percent: number) {
    this.data = { 'percent': percent }
  }
}

// The link is a discovery signal only. Never open it or grant it access to a HAP.
// File delivery is always scoped to INSTALLER and matched by the system's FileOpen resolver.
async function queryInstaller(context: common.UIAbilityContext, result: InstallerInfo): Promise<InstallerInfo> {
  if (!result.enabled) {
    result.status = 'disabled'
    return result
  }
  // Older helpers only declare the generic file scheme. Request the minimum
  // package information needed to identify them, without enumerating abilities.
  if (deviceInfo.sdkApiVersion >= 14) {
    try {
      const grant = abilityAccessCtrl.createAtManager().checkAccessTokenSync(
        context.applicationInfo.accessTokenId, 'ohos.permission.GET_BUNDLE_INFO')
      if (grant !== abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
        result.permission = 'denied'
        result.status = 'denied'
        return result
      }
      const info = await bundleManager.getBundleInfo(INSTALLER, bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION)
      if (info.name !== INSTALLER || !Number.isSafeInteger(info.versionCode) || info.versionCode <= 0) {
        result.diagnostic = 'getBundleInfo: invalid identity'
        return result
      }
      if (info.appInfo?.enabled === false) {
        result.status = 'unavailable'
        result.diagnostic = 'application.enabled=false'
        return result
      }
      // Honor explicit receiver restrictions if the system includes extra details.
      for (const hap of info.hapModulesInfo ?? []) {
        const receiver = hap.abilitiesInfo?.find(ability => ability.name === 'InstallAbility')
        if (receiver && (!receiver.enabled || !receiver.exported)) {
          result.status = 'unavailable'
          result.diagnostic = 'InstallAbility'
          return result
        }
      }
      result.version = info.versionName
      result.status = 'ready'
      result.permission = 'granted'
      return result
    } catch (error) {
      const code = (error as BusinessError).code
      result.diagnostic = 'getBundleInfo: ' + String(code)
      if (code === 17700001) result.status = 'missing'
      if (code === 17700026) result.status = 'unavailable'
      if (code !== 201) return result
      result.status = 'denied'
    }
  }
  // A system grant can still be insufficient for cross-app package queries (201).
  // Probe only the dedicated scheme declared by cooperating helpers.
  try {
    if (bundleManager.canOpenLink(HELPER_LINK)) {
      result.status = 'ready'
      result.diagnostic = ''
    }
  } catch (error) {
    result.diagnostic = 'canOpenLink: ' + String((error as BusinessError).code)
    result.status = 'unknown'
  }
  return result
}

export class HapDelivery {
  private busy: boolean = false
  private disposed: boolean = false
  private session: rcp.Session | null = null
  private readonly directory: string
  private readonly builtinVersion: string
  private cachedVersion: string = ''
  private cachedDigest: string = ''
  private timer: number = -1

  private readonly context: common.UIAbilityContext
  private stopWaiting: (() => void) | null = null

  private readonly store: preferences.Preferences

  constructor(context: common.UIAbilityContext, store: preferences.Preferences) {
    this.store = store
    this.context = context
    this.directory = context.cacheDir + '/orahako_hap'
    let version = ''
    try {
      const bytes = context.resourceManager.getRawFileContentSync('orahako-release.txt')
      version = util.TextDecoder.create('utf-8').decodeToString(bytes).trim()
    } catch (_) { /* A local build without synced resources cannot resolve a release. */ }
    this.builtinVersion = version
    this.clear()
  }

  async info(): Promise<InstallerInfo> {
    const result = new InstallerInfo()
    result.builtinVersion = this.builtinVersion
    result.enabled = this.store.getSync(CONSENT_KEY, false) === true
    return queryInstaller(this.context, result)
  }

  async setEnabled(enabled: boolean): Promise<InstallerInfo> {
    const previous = this.store.getSync(CONSENT_KEY, false) === true
    this.store.putSync(CONSENT_KEY, enabled)
    try {
      await this.store.flush()
    } catch (error) {
      this.store.putSync(CONSENT_KEY, previous)
      throw new Error('Unable to save installer preference')
    }
    return this.info()
  }

  private async canLaunch(): Promise<boolean> {
    const info = await this.info()
    return !this.disposed && info.status === 'ready' && this.store.getSync(CONSENT_KEY, false) === true
  }

  private clear(): void {
    this.cachedVersion = ''
    this.cachedDigest = ''
    try {
      if (fileIo.accessSync(this.directory)) fileIo.rmdirSync(this.directory)
    } catch (_) { /* Retry on the next launch. */ }
  }

  dispose(): void {
    this.disposed = true
    this.stopWaiting?.()
    try { this.session?.cancel() } catch (_) { /* Session already closed. */ }
    if (this.timer !== -1) clearTimeout(this.timer)
    if (!this.busy) this.clear()
  }

  private async download(version: string, path: string, allowCached: boolean): Promise<string> {
    if (this.disposed) return 'cancelled'
    if (allowCached && this.cachedVersion === version && this.cachedDigest && fileIo.accessSync(path) &&
      (await hash.hash(path, 'sha256')).toLowerCase() === this.cachedDigest) return 'ready'
    if (this.disposed) return 'cancelled'
    this.clear()
    fileIo.mkdirSync(this.directory, true)
    const tag = 'v' + version
    const name = `app-harmony-${version}-unsigned.hap`
    let last = -1
    let downloading = false
    const events: rcp.HttpEventsHandler = {
      onDownloadProgress: (total: number, received: number): void => {
        if (!downloading) return
        if (received > MAX_BYTES) { this.session?.cancel(); return }
        if (total <= 0) return
        const percent = Math.min(99, Math.floor(received * 100 / total))
        if (percent !== last) NativeState.dispatch('capabilityEvent', new HapProgress(percent))
        last = percent
      },
    }
    const config: rcp.SessionConfiguration = {
      requestConfiguration: {
        transfer: { autoRedirect: true, timeout: { connectMs: 10000, transferMs: 60000 } },
        tracing: { httpEventsHandler: events },
      },
    }
    const session = rcp.createSession(config)
    this.session = session
    try {
      const request = new rcp.Request(`https://api.github.com/repos/${REPOSITORY}/releases/tags/${tag}`,
        'GET', { 'User-Agent': 'Orahako-Harmony', 'Accept': 'application/vnd.github+json' })
      const response = await session.fetch(request)
      if (response.statusCode === 404) return 'missingAsset'
      if (response.statusCode !== 200 || !response.body) return 'downloadFailed'
      const json = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(response.body))
      const release = JSON.parse(json) as Release
      const asset = release.assets.find(item => item.name === name)
      if (release.tag_name !== tag || !asset) return 'missingAsset'
      if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 || asset.size > MAX_BYTES) return 'invalidAsset'
      if (this.disposed) return 'cancelled'
      downloading = true
      const url = `https://github.com/${REPOSITORY}/releases/download/${tag}/${name}`
      const file = await session.downloadToFile(url, { kind: 'file', file: path })
      if (file.statusCode !== 200) return 'downloadFailed'
      if (fileIo.statSync(path).size !== asset.size ||
        (await hash.hash(path, 'sha256')).toLowerCase() !== asset.digest.substring(7)) return 'invalidAsset'
      this.cachedDigest = asset.digest.substring(7)
      this.cachedVersion = version
      return 'ready'
    } finally {
      this.session = null
      try { session.close() } catch (_) { /* Session already closed. */ }
      if (!this.cachedVersion) this.clear()
    }
  }

  private async launch(path: string): Promise<DeliveryResult> {
    try {
      const uri = fileUri.getUriFromPath(path)
      if (!uri.startsWith('file://') || !uri.endsWith('.hap')) return new DeliveryResult('launchFailed', 'file URI')
      const requestId = util.generateRandomUUID()
      // Match the helper's FileOpen skill within its bundle. Naming the Ability
      // explicitly can trigger the cross-app launch restriction (16000018).
      const result = await this.context.startAbilityForResult({
        bundleName: INSTALLER,
        action: 'ohos.want.action.viewData',
        entities: ['entity.system.default'],
        uri,
        type: 'openharmony.hap',
        flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
        parameters: { 'requestId': requestId },
      })
      const parameters = result.want?.parameters
      if (parameters?.['requestId'] !== requestId) return new DeliveryResult('unconfirmed')
      const status = parameters['status']
      if (result.resultCode === 0 && status === 'installed' &&
        parameters['bundleName'] === this.context.applicationInfo.name) return new DeliveryResult('installed')
      if (result.resultCode === 1 && status === 'cancelled') return new DeliveryResult('cancelled')
      if (result.resultCode === 2 && status === 'failed') {
        const message = parameters['message']
        return new DeliveryResult('failed', typeof message === 'string' ? message.substring(0, 200) : '')
      }
      return new DeliveryResult('unconfirmed')
    } catch (error) {
      const code = (error as BusinessError).code
      return new DeliveryResult('launchFailed', code ? String(code) : 'viewData')
    }
  }

  async deliver(test: boolean, payload: Record<string, Object>): Promise<DeliveryResult> {
    if (this.busy || this.disposed) return new DeliveryResult('busy')
    const action = requiredString(payload, 'action')
    if (action !== 'save' && action !== 'install') throw new Error('Invalid HAP action')
    const version = test ? this.builtinVersion : requiredString(payload, 'version')
    if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version) || version.length > 80) {
      return new DeliveryResult('missingAsset')
    }
    if (!test && version === this.builtinVersion) return new DeliveryResult('noUpdate')
    this.busy = true
    const name = `app-harmony-${version}-unsigned.hap`
    const path = `${this.directory}/${name}`
    try {
      if (action === 'install' && !(await this.canLaunch())) {
        return new DeliveryResult('unavailable')
      }
      if (this.disposed) return new DeliveryResult('cancelled')
      const status = await this.download(version, path, action === 'save')
      if (status !== 'ready') return new DeliveryResult(status)
      if (this.disposed) return new DeliveryResult('cancelled')
      if (action === 'save') {
        NativeState.dispatch('capabilityEvent', new HapProgress(100))
        try {
          const uri = await exportFileWithPicker(this.context, path, name, true)
          if (!uri) return new DeliveryResult('cancelled')
          this.clear()
          return new DeliveryResult('saved')
        } catch (_) { return new DeliveryResult('saveFailed') }
      }
      // Finish the last availability check before starting the result timeout. A late
      // package query must never open an installer after we have returned to the UI.
      if (!(await this.canLaunch())) return new DeliveryResult('unavailable')
      NativeState.dispatch('capabilityEvent', new HapProgress(100))
      const timeout = new Promise<DeliveryResult>((resolve) => {
        this.stopWaiting = () => resolve(new DeliveryResult('unconfirmed'))
        this.timer = setTimeout(this.stopWaiting, 300000)
      })
      const result = await Promise.race([this.launch(path), timeout])
      if (result.status === 'installed') this.clear()
      return result
    } catch (error) {
      const code = (error as BusinessError).code
      return new DeliveryResult('downloadFailed', code ? String(code) : '')
    } finally {
      if (this.timer !== -1) clearTimeout(this.timer)
      this.stopWaiting = null
      this.timer = -1
      this.busy = false
      if (this.disposed) this.clear()
    }
  }
}
