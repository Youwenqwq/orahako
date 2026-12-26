import { common } from '@kit.AbilityKit'
import { deviceInfo } from '@kit.BasicServicesKit'
import { vibrator } from '@kit.SensorServiceKit'
import { ImmersiveMaterialCapability, materialAvailable } from './capabilities/ImmersiveMaterialCapability'
import { NativeState } from './NativeState'
import {
  CapabilityDescriptor,
  NativeCapability,
  NativeCapabilityLifecycle,
  requiredString,
} from './capabilities/NativeCapability'
import { CalendarSyncCapability } from './capabilities/CalendarSyncCapability'
import { ClassRemindersCapability } from './capabilities/ClassRemindersCapability'
import { FilesCapability } from './capabilities/FilesCapability'
import { GeolocationCapability } from './capabilities/GeolocationCapability'
import { MediaPlaybackCapability } from './capabilities/MediaPlaybackCapability'
import { MotionCapability } from './capabilities/MotionCapability'
import { NotificationsCapability } from './capabilities/NotificationsCapability'
import { OtaCapability } from './capabilities/OtaCapability'
import { SecureStorageCapability } from './capabilities/SecureStorageCapability'
import { createWidgetCapabilities } from './capabilities/WidgetsCapabilities'

class EmptyResult {}

class WebViewCheckResult {
  readonly version: number
  readonly userAgent: string

  constructor(version: number, userAgent: string) {
    this.version = version
    this.userAgent = userAgent
  }
}

class HapticsSupportResult {
  readonly hasVibrator: boolean

  constructor(hasVibrator: boolean) {
    this.hasVibrator = hasVibrator
  }
}

class PerformedResult {
  readonly performed: boolean = true
}

class CapabilityDescriptions {
  readonly capabilities: Array<CapabilityDescriptor>

  constructor(capabilities: Array<CapabilityDescriptor>) {
    this.capabilities = capabilities
  }
}

class LeaseResult {
  readonly token: string
  readonly id: string
  readonly version: number
  readonly dependencies: Array<string>

  constructor(token: string, id: string, version: number, dependencies: Array<string>) {
    this.token = token
    this.id = id
    this.version = version
    this.dependencies = dependencies
  }
}

class ReleasedResult {
  readonly released: boolean

  constructor(released: boolean) {
    this.released = released
  }
}

class WebViewCapability implements NativeCapability {
  private material: ImmersiveMaterialCapability
  constructor(material: ImmersiveMaterialCapability) {
    this.material = material
  }

  readonly descriptor: CapabilityDescriptor = {
    id: 'native.webview',
    version: 1,
    methods: ['check', 'checkWebView', 'getSafeArea', 'initSafeArea', 'setSystemBarAppearance'],
  }

  async invoke(method: string, payload: Record<string, Object>): Promise<Object> {
    try {
      if (method === 'getSafeArea') return NativeState.safeArea
      if (method === 'initSafeArea') {
        NativeState.applySafeArea()
        return new EmptyResult()
      }
      if (method === 'setSystemBarAppearance') {
        if (deviceInfo.deviceType === '2in1') return new EmptyResult()
        const isDark = payload['isDark'] === true
        this.material.setDark(isDark)
        // @SuppressWarnings syscap
        await NativeState.mainWindow?.setWindowSystemBarProperties({
          statusBarContentColor: isDark ? '#FFFFFF' : '#000000',
          navigationBarContentColor: isDark ? '#FFFFFF' : '#000000',
        })
        return new EmptyResult()
      }
      if (method === 'check' || method === 'checkWebView') {
        let userAgent = ''
        if (deviceInfo.deviceType !== '2in1') userAgent = NativeState.controller?.getUserAgent() ?? ''
        const match = /Chrome\/(\d+)/.exec(userAgent)
        return new WebViewCheckResult(match ? Number(match[1]) : 132, userAgent)
      }
      throw new Error(`Unsupported native.webview method: ${method}`)
    } catch (error) {
      throw new Error(String(error))
    }
  }
}

class HapticsCapability implements NativeCapability {
  readonly descriptor: CapabilityDescriptor = {
    id: 'native.haptics',
    version: 1,
    methods: ['perform', 'getCapabilities'],
  }
  private readonly durations: Map<string, number> = new Map([
    ['tap', 10],
    ['longPress', 18],
    ['segmentTick', 6],
    ['segmentFrequentTick', 4],
    ['toggleOn', 12],
    ['toggleOff', 8],
    ['gestureThresholdActivate', 12],
    ['gestureThresholdDeactivate', 8],
    ['dragStart', 12],
    ['gestureStart', 10],
    ['gestureEnd', 8],
    ['confirm', 24],
    ['reject', 32],
  ])

  async invoke(method: string, payload: Record<string, Object>): Promise<Object> {
    try {
      if (method === 'getCapabilities') {
        if (deviceInfo.sdkApiVersion >= 19) {
          return new HapticsSupportResult(vibrator.getVibratorInfoSync().length > 0)
        }
        return new HapticsSupportResult(await vibrator.isSupportEffect('haptic.clock.timer'))
      }
      if (method !== 'perform') throw new Error(`Unsupported native.haptics method: ${method}`)
      const effect = requiredString(payload, 'effect')
      const duration = this.durations.get(effect)
      if (duration === undefined) throw new Error(`Unknown haptic effect: ${effect}`)
      await vibrator.startVibration({ type: 'time', duration }, { id: 0, usage: 'touch' })
      return new PerformedResult()
    } catch (error) {
      throw new Error(String(error))
    }
  }
}

export class CapabilityRegistry implements NativeCapabilityLifecycle {
  private readonly capabilities: Map<string, NativeCapability> = new Map()
  private readonly leases: Map<string, string> = new Map()
  private readonly motion: MotionCapability
  private readonly ota: OtaCapability
  private readonly otaReady: Promise<void>
  private readonly mediaPlayback: MediaPlaybackCapability
  private leaseCounter: number = 0

  readonly material = new ImmersiveMaterialCapability()

  constructor(context: common.UIAbilityContext) {
    NativeState.abilityContext = context
    this.motion = new MotionCapability(context)
    this.ota = new OtaCapability(context)
    this.mediaPlayback = new MediaPlaybackCapability(context)
    this.otaReady = this.ota.reconcileOnStartup().catch((error: Error) => {
      console.error(`Unable to reconcile OTA state on startup: ${String(error)}`)
    })
    const all: Array<NativeCapability> = [
      new WebViewCapability(this.material),
      new SecureStorageCapability(context),
      new FilesCapability(context),
      new CalendarSyncCapability(context),
      new NotificationsCapability(context),
      new ClassRemindersCapability(context),
      new GeolocationCapability(context),
      this.motion,
      this.ota,
      this.mediaPlayback,
      new HapticsCapability(),
      ...createWidgetCapabilities(context),
    ]
    if (materialAvailable()) all.push(this.material)
    for (const capability of all) this.capabilities.set(capability.descriptor.id, capability)
    NativeState.capabilityLifecycle = this
  }

  onForeground(): void {
    this.material.onForeground()
    this.motion.onForeground()
  }

  onBackground(): void {
    this.material.onBackground()
    this.motion.onBackground()
  }

  dispose(): void {
    this.material.dispose()
    this.ota.dispose()
    this.motion.dispose()
    this.mediaPlayback.dispose()
    if (NativeState.capabilityLifecycle === this) NativeState.capabilityLifecycle = null
  }

  describe(): string {
    return JSON.stringify(new CapabilityDescriptions(Array.from(this.capabilities.values()).map((item) => item.descriptor)))
  }

  acquire(idWithVersion: string): string {
    const separator = idWithVersion.lastIndexOf('@')
    const id = separator >= 0 ? idWithVersion.substring(0, separator) : idWithVersion
    const version = separator >= 0 ? Number(idWithVersion.substring(separator + 1)) : 1
    const capability = this.capabilities.get(id)
    if (!capability || capability.descriptor.version !== version) throw new Error(`Capability is unavailable: ${idWithVersion}`)
    const token = `harmony-${++this.leaseCounter}-${Date.now()}`
    this.leases.set(token, idWithVersion)
    return JSON.stringify(new LeaseResult(token, id, version, []))
  }

  release(token: string): string {
    return JSON.stringify(new ReleasedResult(this.leases.delete(token)))
  }

  async invoke(idWithVersion: string, method: string, payloadJson: string): Promise<string> {
    await this.otaReady
    const separator = idWithVersion.lastIndexOf('@')
    const id = separator >= 0 ? idWithVersion.substring(0, separator) : idWithVersion
    const capability = this.capabilities.get(id)
    if (!capability || (capability === this.material && idWithVersion !== 'native.immersive-material@1')) {
      throw new Error(`Capability is unavailable: ${idWithVersion}`)
    }
    const payload = JSON.parse(payloadJson) as Record<string, Object>
    return JSON.stringify(await capability.invoke(method, payload))
  }
}
