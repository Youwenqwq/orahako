import { loadNativeCapabilities, type PluginNativeService } from "./native"

export const NATIVE_GEOLOCATION_CAPABILITY = "native.geolocation@1"

export type CoordinateSystem = "wgs84" | "gcj02" | "bd09"

export interface GeoCoordinates {
  readonly latitude: number
  readonly longitude: number
}

const PI = Math.PI
const X_PI = (Math.PI * 3000) / 180
const KRASOVSKY_A = 6378245.0
const KRASOVSKY_EE = 0.00669342162296594323

function isOutOfChina(latitude: number, longitude: number): boolean {
  return longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320.0 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

function wgs84Delta(latitude: number, longitude: number): GeoCoordinates {
  let dLat = transformLat(longitude - 105.0, latitude - 35.0)
  let dLng = transformLng(longitude - 105.0, latitude - 35.0)
  const radLat = (latitude / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - KRASOVSKY_EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((KRASOVSKY_A * (1 - KRASOVSKY_EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((KRASOVSKY_A / sqrtMagic) * Math.cos(radLat) * PI)
  return { latitude: dLat, longitude: dLng }
}

function wgs84ToGcj02(coords: GeoCoordinates): GeoCoordinates {
  if (isOutOfChina(coords.latitude, coords.longitude)) {
    return { latitude: coords.latitude, longitude: coords.longitude }
  }
  const delta = wgs84Delta(coords.latitude, coords.longitude)
  return {
    latitude: coords.latitude + delta.latitude,
    longitude: coords.longitude + delta.longitude,
  }
}

function gcj02ToWgs84(coords: GeoCoordinates): GeoCoordinates {
  if (isOutOfChina(coords.latitude, coords.longitude)) {
    return { latitude: coords.latitude, longitude: coords.longitude }
  }
  let wgsLat = coords.latitude
  let wgsLng = coords.longitude
  for (let i = 0; i < 6; i++) {
    const gcj = wgs84ToGcj02({ latitude: wgsLat, longitude: wgsLng })
    const dLat = gcj.latitude - coords.latitude
    const dLng = gcj.longitude - coords.longitude
    wgsLat -= dLat
    wgsLng -= dLng
    if (Math.abs(dLat) < 1e-9 && Math.abs(dLng) < 1e-9) break
  }
  return { latitude: wgsLat, longitude: wgsLng }
}

function gcj02ToBd09(coords: GeoCoordinates): GeoCoordinates {
  const x = coords.longitude
  const y = coords.latitude
  const z = Math.sqrt(x * x + y * y) + 0.00002 * Math.sin(y * X_PI)
  const theta = Math.atan2(y, x) + 0.000003 * Math.cos(x * X_PI)
  return {
    latitude: z * Math.sin(theta) + 0.006,
    longitude: z * Math.cos(theta) + 0.0065,
  }
}

function bd09ToGcj02(coords: GeoCoordinates): GeoCoordinates {
  const x = coords.longitude - 0.0065
  const y = coords.latitude - 0.006
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI)
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI)
  return {
    latitude: z * Math.sin(theta),
    longitude: z * Math.cos(theta),
  }
}

/**
 * Converts geographic coordinates between WGS-84, GCJ-02 (Mars), and BD-09 (Baidu).
 * Coordinates outside mainland China bypass the WGS-84 <-> GCJ-02 offset.
 */
export function convertCoordinates(
  coords: GeoCoordinates,
  from: CoordinateSystem,
  to: CoordinateSystem
): GeoCoordinates {
  if (from === to) {
    return { latitude: coords.latitude, longitude: coords.longitude }
  }
  const gcj =
    from === "wgs84"
      ? wgs84ToGcj02(coords)
      : from === "bd09"
        ? bd09ToGcj02(coords)
        : { latitude: coords.latitude, longitude: coords.longitude }
  if (to === "gcj02") return gcj
  if (to === "wgs84") return gcj02ToWgs84(gcj)
  return gcj02ToBd09(gcj)
}

export type GeolocationErrorCode =
  "permission_denied" | "position_unavailable" | "timeout" | "unsupported"

export class GeolocationError extends Error {
  readonly code: GeolocationErrorCode

  constructor(code: GeolocationErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "GeolocationError"
    this.code = code
  }
}

export interface GeolocationCoordinatesSnapshot {
  readonly latitude: number
  readonly longitude: number
  readonly accuracy: number
  readonly altitude?: number
  readonly altitudeAccuracy?: number
  readonly heading?: number
  readonly speed?: number
}

export interface GeolocationPositionSnapshot {
  readonly coords: GeolocationCoordinatesSnapshot
  readonly coordinateSystem: CoordinateSystem
  readonly timestamp: number
}

export interface GeolocationOptions {
  readonly enableHighAccuracy?: boolean
  readonly timeout?: number
  readonly maximumAge?: number
  /** Target coordinate system for the returned position. Defaults to `"wgs84"`. */
  readonly coordinateSystem?: CoordinateSystem
  /** Optional override for capability loading (primarily for tests). */
  readonly loadCapabilities?: () => Promise<unknown>
}

interface RawPositionResult {
  readonly coords?: {
    readonly latitude?: unknown
    readonly longitude?: unknown
    readonly accuracy?: unknown
    readonly altitude?: unknown
    readonly altitudeAccuracy?: unknown
    readonly heading?: unknown
    readonly speed?: unknown
  }
  readonly timestamp?: unknown
}

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function normalizeNativeError(error: unknown): GeolocationError {
  if (error instanceof GeolocationError) return error
  const message = error instanceof Error ? error.message : String(error)
  if (/permission\s+denied/i.test(message)) {
    return new GeolocationError("permission_denied", message, { cause: error })
  }
  if (/no position fix within|timeout|timed?\s*out/i.test(message)) {
    return new GeolocationError("timeout", message, { cause: error })
  }
  if (/unavailable on this device/i.test(message)) {
    return new GeolocationError("unsupported", message, { cause: error })
  }
  return new GeolocationError("position_unavailable", message, { cause: error })
}

function normalizeBrowserError(error: unknown): GeolocationError {
  if (error instanceof GeolocationError) return error
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined
  const message =
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string" &&
    (error as { message: string }).message.length > 0
      ? (error as { message: string }).message
      : "Location unavailable"
  if (code === 1) {
    return new GeolocationError("permission_denied", message, { cause: error })
  }
  if (code === 3) {
    return new GeolocationError("timeout", message, { cause: error })
  }
  return new GeolocationError("position_unavailable", message, { cause: error })
}

function normalizePosition(
  raw: RawPositionResult | null | undefined,
  coordinateSystem: CoordinateSystem
): GeolocationPositionSnapshot {
  const lat = optionalFiniteNumber(raw?.coords?.latitude)
  const lng = optionalFiniteNumber(raw?.coords?.longitude)
  if (lat === undefined || lng === undefined) {
    throw new GeolocationError("position_unavailable", "Location unavailable: invalid coordinates")
  }
  const converted = convertCoordinates({ latitude: lat, longitude: lng }, "wgs84", coordinateSystem)
  const accuracy = optionalFiniteNumber(raw?.coords?.accuracy) ?? 0
  const altitude = optionalFiniteNumber(raw?.coords?.altitude)
  const altitudeAccuracy = optionalFiniteNumber(raw?.coords?.altitudeAccuracy)
  const heading = optionalFiniteNumber(raw?.coords?.heading)
  const speed = optionalFiniteNumber(raw?.coords?.speed)
  const timestamp = optionalFiniteNumber(raw?.timestamp) ?? Date.now()
  return {
    coords: {
      latitude: converted.latitude,
      longitude: converted.longitude,
      accuracy,
      ...(altitude !== undefined ? { altitude } : {}),
      ...(altitudeAccuracy !== undefined ? { altitudeAccuracy } : {}),
      ...(heading !== undefined ? { heading } : {}),
      ...(speed !== undefined ? { speed } : {}),
    },
    coordinateSystem,
    timestamp,
  }
}

/** Returns whether the current native host exposes `native.geolocation@1`. */
export function hasGeolocationCapability(native: PluginNativeService): boolean {
  return native.isNative && native.capabilities.has(NATIVE_GEOLOCATION_CAPABILITY)
}

/**
 * Resolves the current device position through `native.geolocation@1` on native
 * hosts and falls back to `navigator.geolocation.getCurrentPosition` on Web.
 * Permission prompting is handled by the underlying host or browser. Failures
 * are normalized to `GeolocationError` with a stable `code`.
 */
export async function getCurrentPosition(
  native: PluginNativeService,
  options?: GeolocationOptions
): Promise<GeolocationPositionSnapshot> {
  const coordinateSystem: CoordinateSystem = options?.coordinateSystem ?? "wgs84"
  const requestOptions: PositionOptions = {
    enableHighAccuracy: options?.enableHighAccuracy ?? false,
    ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options?.maximumAge !== undefined ? { maximumAge: options.maximumAge } : {}),
  }

  if (native.isNative) {
    const ensureLoaded = options?.loadCapabilities ?? loadNativeCapabilities
    await ensureLoaded().catch(() => {})
    if (!native.capabilities.has(NATIVE_GEOLOCATION_CAPABILITY)) {
      throw new GeolocationError("unsupported", "Location capability is unavailable on this host")
    }
    try {
      const position = await native.capabilities.invoke<RawPositionResult>(
        NATIVE_GEOLOCATION_CAPABILITY,
        "getCurrentPosition",
        {
          enableHighAccuracy: requestOptions.enableHighAccuracy,
          ...(requestOptions.timeout !== undefined ? { timeout: requestOptions.timeout } : {}),
          ...(requestOptions.maximumAge !== undefined
            ? { maximumAge: requestOptions.maximumAge }
            : {}),
        }
      )
      return normalizePosition(position, coordinateSystem)
    } catch (error) {
      throw normalizeNativeError(error)
    }
  }

  if (typeof navigator !== "undefined" && "geolocation" in navigator && navigator.geolocation) {
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, requestOptions)
      })
      return normalizePosition(
        {
          coords: {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            altitude: position.coords.altitude,
            altitudeAccuracy: position.coords.altitudeAccuracy,
            heading: position.coords.heading,
            speed: position.coords.speed,
          },
          timestamp: position.timestamp,
        },
        coordinateSystem
      )
    } catch (error) {
      throw normalizeBrowserError(error)
    }
  }

  throw new GeolocationError("unsupported", "Location unavailable")
}
