import { loadNativeCapabilities, type PluginNativeService } from "./native"

export const NATIVE_GEOLOCATION_CAPABILITY = "native.geolocation@1"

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
  readonly timestamp: number
}

export interface GeolocationOptions {
  readonly enableHighAccuracy?: boolean
  readonly timeout?: number
  readonly maximumAge?: number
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

function normalizePosition(raw: RawPositionResult | null | undefined): GeolocationPositionSnapshot {
  const lat = optionalFiniteNumber(raw?.coords?.latitude)
  const lng = optionalFiniteNumber(raw?.coords?.longitude)
  if (lat === undefined || lng === undefined) {
    throw new GeolocationError("position_unavailable", "Location unavailable: invalid coordinates")
  }
  const accuracy = optionalFiniteNumber(raw?.coords?.accuracy) ?? 0
  const altitude = optionalFiniteNumber(raw?.coords?.altitude)
  const altitudeAccuracy = optionalFiniteNumber(raw?.coords?.altitudeAccuracy)
  const heading = optionalFiniteNumber(raw?.coords?.heading)
  const speed = optionalFiniteNumber(raw?.coords?.speed)
  const timestamp = optionalFiniteNumber(raw?.timestamp) ?? Date.now()
  return {
    coords: {
      latitude: lat,
      longitude: lng,
      accuracy,
      ...(altitude !== undefined ? { altitude } : {}),
      ...(altitudeAccuracy !== undefined ? { altitudeAccuracy } : {}),
      ...(heading !== undefined ? { heading } : {}),
      ...(speed !== undefined ? { speed } : {}),
    },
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
      return normalizePosition(position)
    } catch (error) {
      throw normalizeNativeError(error)
    }
  }

  if (typeof navigator !== "undefined" && "geolocation" in navigator && navigator.geolocation) {
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, requestOptions)
      })
      return normalizePosition({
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
      })
    } catch (error) {
      throw normalizeBrowserError(error)
    }
  }

  throw new GeolocationError("unsupported", "Location unavailable")
}
