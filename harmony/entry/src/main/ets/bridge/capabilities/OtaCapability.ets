import { bundleManager, common } from '@kit.AbilityKit'
import { preferences } from '@kit.ArkData'
import { deviceInfo, zlib } from '@kit.BasicServicesKit'
import { fileIo } from '@kit.CoreFileKit'
import { cryptoFramework } from '@kit.CryptoArchitectureKit'
import { rcp } from '@kit.RemoteCommunicationKit'
import { HapDelivery } from './HapDelivery'
import { NativeState } from '../NativeState'
import { CapabilityDescriptor, NativeCapability, requiredString } from './NativeCapability'

const STORE_NAME = 'orahako_ota_store'
const READY_TIMEOUT_MS = 15000
const HASH_CHUNK_SIZE = 64 * 1024

class OtaState {
  installedVersionCode: number = -1
  activeId: string = ''
  activeVersion: string = 'builtin'
  previousId: string = ''
  previousVersion: string = 'builtin'
  nextId: string = ''
  nextVersion: string = ''
  awaitingReady: boolean = false
  stagedBundles: Map<string, string> = new Map()
}

class OtaSnapshot {
  readonly id: string
  readonly version: string
  readonly builtin: boolean

  constructor(id: string, version: string, builtin: boolean) {
    this.id = id
    this.version = version
    this.builtin = builtin
  }
}

class ReloadResult {
  readonly reloaded: boolean = true
}

class DownloadProgress {
  readonly percent: number

  constructor(percent: number) {
    this.percent = percent
  }
}

class OtaCapabilityEvent {
  readonly capabilityId: string = 'native.ota'
  readonly event: string
  readonly data: DownloadProgress

  constructor(event: string, data: DownloadProgress) {
    this.event = event
    this.data = data
  }
}

export class OtaCapability implements NativeCapability {
  readonly descriptor: CapabilityDescriptor = {
    id: 'native.ota',
    version: 1,
    methods: ['download', 'setNext', 'reload', 'notifyAppReady', 'reset', 'current',
      'getDebugInstallerInfo', 'setDebugInstallerEnabled', 'installHarmonyUpdate', 'testHarmonyInstaller'],
  }

  private readonly hap: HapDelivery
  private readonly rootDir: string
  private readonly stagingDir: string
  private readonly bundlesDir: string
  private readonly store: preferences.Preferences
  private state: OtaState = new OtaState()
  private watchdog: number = -1

  constructor(context: common.UIAbilityContext) {
    this.rootDir = `${context.filesDir}/orahako_ota`
    this.stagingDir = `${this.rootDir}/staging`
    this.bundlesDir = `${this.rootDir}/bundles`
    try {
      this.store = preferences.getPreferencesSync(context, { name: STORE_NAME })
    } catch (error) {
      throw new Error(`Unable to open OTA preferences: ${String(error)}`)
    }
    this.hap = new HapDelivery(context, this.store)
  }

  reconcileOnStartup(): void {
    this.state = this.readState()
    const versionCode = this.installedVersionCode()
    if (versionCode !== this.state.installedVersionCode) {
      this.removePath(this.bundlesDir)
      this.removePath(this.stagingDir)
      this.state = new OtaState()
      this.state.installedVersionCode = versionCode
      this.saveState()
      NativeState.webBundleDir = null
      return
    }

    if (this.state.awaitingReady) {
      this.rollback()
    }

    if (this.state.nextId.length > 0 && this.bundleExists(this.state.nextId)) {
      this.promoteNext()
    }

    if (this.state.activeId.length > 0 && !this.bundleExists(this.state.activeId)) {
      this.state.activeId = ''
      this.state.activeVersion = 'builtin'
      this.state.previousId = ''
      this.state.previousVersion = 'builtin'
      this.state.awaitingReady = false
      this.saveState()
    }
    NativeState.webBundleDir = this.activeDir()
  }

  async invoke(method: string, payload: Record<string, Object>): Promise<Object> {
    if (method === 'setDebugInstallerEnabled') {
      const enabled = payload['enabled']
      if (typeof enabled !== 'boolean') throw new Error('Expected boolean enabled')
      return this.hap.setEnabled(enabled)
    }
    if (method === 'getDebugInstallerInfo') return this.hap.info()
    if (method === 'installHarmonyUpdate') return this.hap.deliver(false, payload)
    if (method === 'testHarmonyInstaller') return this.hap.deliver(true, payload)
    if (method === 'download') return this.download(payload)
    if (method === 'setNext') return this.setNext(payload)
    if (method === 'reload') return this.reload()
    if (method === 'notifyAppReady') return this.notifyAppReady()
    if (method === 'reset') return this.reset()
    if (method === 'current') return this.current()
    throw new Error(`Unsupported native.ota method: ${method}`)
  }

  dispose(): void {
    this.hap.dispose()
    this.cancelWatchdog()
  }

  private async download(payload: Record<string, Object>): Promise<OtaSnapshot> {
    const url = requiredString(payload, 'url')
    const version = requiredString(payload, 'version')
    const sha256 = requiredString(payload, 'sha256')
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid sha256')

    const id = `ota-${Date.now()}-${Math.floor(Math.random() * 10000)}`
    const zipPath = `${this.stagingDir}/${id}.zip`
    let lastPercent = -1
    let session: rcp.Session | null = null
    try {
      this.ensureDirectory(this.stagingDir)
      const eventsHandler: rcp.HttpEventsHandler = {
        onDownloadProgress: (totalSize: number, transferredSize: number): void => {
          if (totalSize <= 0) return
          const percent = Math.min(100, Math.max(0, Math.floor(transferredSize * 100 / totalSize)))
          if (percent === lastPercent) return
          lastPercent = percent
          NativeState.dispatch('capabilityEvent',
            new OtaCapabilityEvent('downloadProgress', new DownloadProgress(percent)))
        },
      }
      const configuration: rcp.SessionConfiguration = {
        requestConfiguration: {
          tracing: {
            httpEventsHandler: eventsHandler,
          },
        },
      }
      session = rcp.createSession(configuration)
      const response = await session.downloadToFile(url, { kind: 'file', file: zipPath })
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`HTTP ${response.statusCode}`)
      }

      const actualHash = await this.sha256(zipPath)
      if (actualHash !== sha256) throw new Error('SHA-256 mismatch')
      await this.extract(id, zipPath, version)
      return new OtaSnapshot(id, version, false)
    } catch (error) {
      throw new Error((error as Error).message)
    } finally {
      if (session !== null) {
        try {
          session.close()
        } catch {
          // The transfer has already completed or failed.
        }
      }
      this.cleanupPath(zipPath)
    }
  }

  private async setNext(payload: Record<string, Object>): Promise<OtaSnapshot> {
    const id = requiredString(payload, 'id')
    const version = this.state.stagedBundles.get(id)
    if (version === undefined || !this.bundleExists(id)) {
      throw new Error(`Unknown staged OTA bundle: ${id}`)
    }
    this.state.nextId = id
    this.state.nextVersion = version
    await this.saveStateAsync()
    return new OtaSnapshot(id, version, false)
  }

  private async reload(): Promise<ReloadResult> {
    this.cancelWatchdog()
    if (this.state.nextId.length > 0 && this.bundleExists(this.state.nextId)) {
      await this.promoteNextAsync()
    }
    NativeState.webBundleDir = this.activeDir()
    NativeState.reloadWebView()
    return new ReloadResult()
  }

  private async notifyAppReady(): Promise<OtaSnapshot> {
    this.cancelWatchdog()
    if (this.state.awaitingReady) {
      this.pruneBundles()
      this.state.awaitingReady = false
      this.state.previousId = ''
      this.state.previousVersion = 'builtin'
      await this.saveStateAsync()
    }
    return this.current()
  }

  private async reset(): Promise<OtaSnapshot> {
    this.cancelWatchdog()
    this.removePath(this.bundlesDir)
    this.removePath(this.stagingDir)
    const versionCode = this.state.installedVersionCode
    this.state = new OtaState()
    this.state.installedVersionCode = versionCode
    await this.saveStateAsync()
    NativeState.webBundleDir = null
    NativeState.reloadWebView()
    return this.current()
  }

  private current(): OtaSnapshot {
    if (this.state.activeId.length === 0) return new OtaSnapshot('builtin', 'builtin', true)
    return new OtaSnapshot(this.state.activeId, this.state.activeVersion, false)
  }

  private applyNextPromotion(): void {
    this.state.previousId = this.state.activeId
    this.state.previousVersion = this.state.activeVersion
    this.state.activeId = this.state.nextId
    this.state.activeVersion = this.state.nextVersion
    this.state.nextId = ''
    this.state.nextVersion = ''
    this.state.awaitingReady = true
  }

  private promoteNext(): void {
    this.applyNextPromotion()
    this.saveState()
    this.armWatchdog()
  }

  private async promoteNextAsync(): Promise<void> {
    this.applyNextPromotion()
    await this.saveStateAsync()
    this.armWatchdog()
  }

  private rollback(): void {
    const failedId = this.state.activeId
    const hasPrevious = this.state.previousId.length > 0 && this.bundleExists(this.state.previousId)
    this.state.activeId = hasPrevious ? this.state.previousId : ''
    this.state.activeVersion = hasPrevious ? this.state.previousVersion : 'builtin'
    this.state.previousId = ''
    this.state.previousVersion = 'builtin'
    this.state.awaitingReady = false
    if (failedId.length > 0 && failedId !== this.state.activeId) {
      this.removePath(`${this.bundlesDir}/${failedId}`)
      this.state.stagedBundles.delete(failedId)
    }
    this.saveState()
    NativeState.webBundleDir = this.activeDir()
  }

  private armWatchdog(): void {
    this.cancelWatchdog()
    this.watchdog = setTimeout(() => {
      this.watchdog = -1
      if (!this.state.awaitingReady) return
      try {
        this.rollback()
        NativeState.reloadWebView()
      } catch (error) {
        console.error(`Unable to roll back unready OTA bundle: ${String(error)}`)
      }
    }, READY_TIMEOUT_MS)
  }

  private cancelWatchdog(): void {
    if (this.watchdog < 0) return
    clearTimeout(this.watchdog)
    this.watchdog = -1
  }

  private activeDir(): string | null {
    return this.state.activeId.length > 0 ? `${this.bundlesDir}/${this.state.activeId}` : null
  }

  private bundleExists(id: string): boolean {
    try {
      return id.length > 0 && fileIo.accessSync(`${this.bundlesDir}/${id}/index.html`)
    } catch {
      return false
    }
  }

  private async extract(id: string, zipPath: string, version: string): Promise<void> {
    const targetDir = `${this.bundlesDir}/${id}`
    const temporaryDir = `${this.bundlesDir}/${id}.extracting`
    this.removePath(temporaryDir)
    this.removePath(targetDir)
    try {
      this.ensureDirectory(temporaryDir)
      await zlib.decompressFile(zipPath, temporaryDir)
      fileIo.renameSync(temporaryDir, targetDir)
      if (!this.bundleExists(id)) throw new Error('OTA bundle missing index.html')
      this.state.stagedBundles.set(id, version)
      this.saveState()
    } catch (error) {
      this.cleanupPath(temporaryDir)
      this.cleanupPath(targetDir)
      throw new Error((error as Error).message)
    }
  }

  private async sha256(path: string): Promise<string> {
    if (canIUse('SystemCapability.Security.CryptoFramework.MessageDigest')) {
      let file: fileIo.File | null = null
      try {
        // @SuppressWarnings syscap
        const md = cryptoFramework.createMd('SHA256')
        file = fileIo.openSync(path, fileIo.OpenMode.READ_ONLY)
        const buffer = new ArrayBuffer(HASH_CHUNK_SIZE)
        let count = fileIo.readSync(file.fd, buffer)
        while (count > 0) {
          const input: cryptoFramework.DataBlob = { data: new Uint8Array(buffer, 0, count) }
          // @SuppressWarnings syscap
          await md.update(input)
          count = fileIo.readSync(file.fd, buffer)
        }
        // @SuppressWarnings syscap
        const result = await md.digest()
        return Array.from(new Uint8Array(result.data))
          .map((value: number) => value.toString(16).padStart(2, '0'))
          .join('')
      } catch (error) {
        throw new Error(String(error))
      } finally {
        if (file !== null) {
          try {
            fileIo.closeSync(file)
          } catch {
            // Hashing has already completed or failed.
          }
        }
      }
    }
    throw new Error('SHA-256 is unavailable on this device')
  }

  private installedVersionCode(): number {
    try {
      return bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionCode
    } catch (error) {
      throw new Error(`Unable to read installed version: ${String(error)}`)
    }
  }

  private readState(): OtaState {
    const state = new OtaState()
    try {
      const installed = this.store.getSync('installed_version_code', -1)
      const activeId = this.store.getSync('active_id', '')
      const activeVersion = this.store.getSync('active_version', 'builtin')
      const previousId = this.store.getSync('previous_id', '')
      const previousVersion = this.store.getSync('previous_version', 'builtin')
      const nextId = this.store.getSync('next_id', '')
      const nextVersion = this.store.getSync('next_version', '')
      const awaitingReady = this.store.getSync('awaiting_ready', false)
      const staged = this.store.getSync('staged_bundles', '{}')
      if (typeof installed === 'number') state.installedVersionCode = installed
      if (typeof activeId === 'string') state.activeId = activeId
      if (typeof activeVersion === 'string') state.activeVersion = activeVersion
      if (typeof previousId === 'string') state.previousId = previousId
      if (typeof previousVersion === 'string') state.previousVersion = previousVersion
      if (typeof nextId === 'string') state.nextId = nextId
      if (typeof nextVersion === 'string') state.nextVersion = nextVersion
      if (typeof awaitingReady === 'boolean') state.awaitingReady = awaitingReady
      if (typeof staged === 'string') {
        const parsed = JSON.parse(staged) as Record<string, Object>
        const bundles = new Map<string, string>()
        for (const id of Object.keys(parsed)) {
          const version = parsed[id]
          if (typeof version === 'string') bundles.set(id, version)
        }
        state.stagedBundles = bundles
      }
    } catch {
      return new OtaState()
    }
    return state
  }

  private stageStateToPreferences(): void {
    this.store.putSync('installed_version_code', this.state.installedVersionCode)
    this.store.putSync('active_id', this.state.activeId)
    this.store.putSync('active_version', this.state.activeVersion)
    this.store.putSync('previous_id', this.state.previousId)
    this.store.putSync('previous_version', this.state.previousVersion)
    this.store.putSync('next_id', this.state.nextId)
    this.store.putSync('next_version', this.state.nextVersion)
    this.store.putSync('awaiting_ready', this.state.awaitingReady)
    const stagedBundles: Record<string, string> = {}
    for (const entry of this.state.stagedBundles) stagedBundles[entry[0]] = entry[1]
    this.store.putSync('staged_bundles', JSON.stringify(stagedBundles))
  }

  private saveState(): void {
    try {
      this.stageStateToPreferences()
      if (deviceInfo.sdkApiVersion >= 14) {
        this.store.flushSync()
      } else {
        this.store.flush().catch((error: Error) => {
          console.error(`Unable to flush OTA preferences: ${error.message}`)
        })
      }
    } catch (error) {
      throw new Error(`Unable to persist OTA state: ${String(error)}`)
    }
  }

  private async saveStateAsync(): Promise<void> {
    try {
      this.stageStateToPreferences()
      if (deviceInfo.sdkApiVersion >= 14) {
        this.store.flushSync()
      } else {
        await this.store.flush()
      }
    } catch (error) {
      throw new Error(`Unable to persist OTA state: ${String(error)}`)
    }
  }

  private pruneBundles(): void {
    try {
      if (!fileIo.accessSync(this.bundlesDir)) return
      const keep = new Set<string>([this.state.activeId, this.state.nextId])
      for (const name of fileIo.listFileSync(this.bundlesDir)) {
        if (!keep.has(name)) {
          this.removePath(`${this.bundlesDir}/${name}`)
          this.state.stagedBundles.delete(name)
        }
      }
    } catch (error) {
      throw new Error(`Unable to prune OTA bundles: ${String(error)}`)
    }
  }

  private ensureDirectory(path: string): void {
    try {
      if (!fileIo.accessSync(path)) fileIo.mkdirSync(path, true)
    } catch (error) {
      throw new Error(`Unable to create OTA directory: ${String(error)}`)
    }
  }

  private removePath(path: string): void {
    try {
      if (fileIo.accessSync(path)) fileIo.rmdirSync(path)
    } catch (error) {
      throw new Error((error as Error).message)
    }
  }

  private cleanupPath(path: string): void {
    try {
      this.removePath(path)
    } catch {
      // Cleanup is best-effort and must not hide the original OTA failure.
    }
  }
}
