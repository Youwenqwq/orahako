import { afterEach, describe, expect, it, vi } from "vitest"
import {
  GeolocationError,
  NATIVE_GEOLOCATION_CAPABILITY,
  convertCoordinates,
  getCurrentPosition,
  hasGeolocationCapability,
  type PluginNativeService,
} from "../src"

function createMockNative(overrides: {
  isNative?: boolean
  hasGeo?: boolean
  invoke?: PluginNativeService["capabilities"]["invoke"]
}): PluginNativeService {
  const hasGeo = overrides.hasGeo ?? true
  return {
    isNative: overrides.isNative ?? true,
    platform: overrides.isNative === false ? "web" : "android",
    capabilities: {
      list: () =>
        hasGeo
          ? [
              {
                id: "native.geolocation",
                version: 1,
                methods: ["checkPermissions", "getCurrentPosition", "requestPermissions"],
              },
            ]
          : [],
      has: (id) => hasGeo && id === NATIVE_GEOLOCATION_CAPABILITY,
      acquire: async () => async () => {},
      invoke:
        overrides.invoke ??
        (async <T>() =>
          ({
            coords: { latitude: 39.9, longitude: 119.5, accuracy: 5 },
            timestamp: 1_700_000_000_000,
          }) as T),
    },
    saveImage: async () => ({ uri: "" }),
    requestNotificationPermission: async () => false,
    requestExactAlarmPermission: async () => false,
    requestBatteryOptimizationExemption: async () => false,
    onForeground: () => () => {},
    getDeviceInfo: async () => undefined,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("geolocation helper", () => {
  it("reports capability availability only on native hosts exposing native.geolocation@1", () => {
    expect(hasGeolocationCapability(createMockNative({ isNative: true, hasGeo: true }))).toBe(true)
    expect(hasGeolocationCapability(createMockNative({ isNative: true, hasGeo: false }))).toBe(
      false
    )
    expect(hasGeolocationCapability(createMockNative({ isNative: false, hasGeo: true }))).toBe(
      false
    )
  })

  it("uses native.geolocation@1 on native hosts and forwards options", async () => {
    const invoke = vi.fn(async () => ({
      coords: {
        latitude: 39.9352,
        longitude: 119.6001,
        accuracy: 12.5,
        altitude: 18,
        altitudeAccuracy: null,
        heading: 90,
        speed: 1.5,
      },
      timestamp: 123456,
    }))
    const native = createMockNative({ invoke: invoke as never })

    const position = await getCurrentPosition(native, {
      enableHighAccuracy: true,
      timeout: 10_000,
      maximumAge: 0,
      loadCapabilities: async () => [],
    })

    expect(invoke).toHaveBeenCalledWith(NATIVE_GEOLOCATION_CAPABILITY, "getCurrentPosition", {
      enableHighAccuracy: true,
      timeout: 10_000,
      maximumAge: 0,
    })
    expect(position).toEqual({
      coords: {
        latitude: 39.9352,
        longitude: 119.6001,
        accuracy: 12.5,
        altitude: 18,
        heading: 90,
        speed: 1.5,
      },
      coordinateSystem: "wgs84",
      timestamp: 123456,
    })
  })

  it("converts returned coordinates when coordinateSystem is requested", async () => {
    const invoke = vi.fn(async () => ({
      coords: {
        latitude: 39.9087,
        longitude: 116.3975,
        accuracy: 8,
      },
      timestamp: 456789,
    }))
    const native = createMockNative({ invoke: invoke as never })

    const position = await getCurrentPosition(native, {
      enableHighAccuracy: true,
      coordinateSystem: "bd09",
      loadCapabilities: async () => [],
    })

    // Native capability remains WGS-84 only; coordinateSystem is not forwarded.
    expect(invoke).toHaveBeenCalledWith(NATIVE_GEOLOCATION_CAPABILITY, "getCurrentPosition", {
      enableHighAccuracy: true,
    })
    const expected = convertCoordinates({ latitude: 39.9087, longitude: 116.3975 }, "wgs84", "bd09")
    expect(position.coordinateSystem).toBe("bd09")
    expect(position.coords.latitude).toBeCloseTo(expected.latitude, 8)
    expect(position.coords.longitude).toBeCloseTo(expected.longitude, 8)
    expect(position.coords.accuracy).toBe(8)
  })

  it("maps native errors into typed GeolocationError codes", async () => {
    const deniedNative = createMockNative({
      invoke: async () => {
        throw new Error("Location permission denied")
      },
    })
    await expect(
      getCurrentPosition(deniedNative, { loadCapabilities: async () => [] })
    ).rejects.toMatchObject({ name: "GeolocationError", code: "permission_denied" })

    const timeoutNative = createMockNative({
      invoke: async () => {
        throw new Error("Location unavailable: no position fix within 10000 ms")
      },
    })
    await expect(
      getCurrentPosition(timeoutNative, { loadCapabilities: async () => [] })
    ).rejects.toMatchObject({ name: "GeolocationError", code: "timeout" })

    const unavailableNative = createMockNative({
      invoke: async () => {
        throw new Error("Location unavailable: no location provider is enabled")
      },
    })
    await expect(
      getCurrentPosition(unavailableNative, { loadCapabilities: async () => [] })
    ).rejects.toMatchObject({ name: "GeolocationError", code: "position_unavailable" })

    const missingCapNative = createMockNative({ hasGeo: false })
    await expect(
      getCurrentPosition(missingCapNative, { loadCapabilities: async () => [] })
    ).rejects.toMatchObject({ name: "GeolocationError", code: "unsupported" })
  })

  it("falls back to navigator.geolocation on Web and normalizes error codes", async () => {
    const getPos = vi.fn((success: PositionCallback, _error?: PositionErrorCallback | null) => {
      success({
        coords: {
          latitude: 31.2,
          longitude: 121.5,
          accuracy: 20,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
        } as GeolocationCoordinates,
        timestamp: 999,
      } as GeolocationPosition)
    })
    vi.stubGlobal("navigator", {
      geolocation: { getCurrentPosition: getPos },
    })

    const webNative = createMockNative({ isNative: false, hasGeo: false })
    const position = await getCurrentPosition(webNative, {
      enableHighAccuracy: true,
      timeout: 5000,
    })
    expect(position).toEqual({
      coords: { latitude: 31.2, longitude: 121.5, accuracy: 20 },
      coordinateSystem: "wgs84",
      timestamp: 999,
    })

    getPos.mockImplementationOnce((_success, error) => {
      error?.({ code: 1, message: "User denied Geolocation" } as GeolocationPositionError)
    })
    await expect(getCurrentPosition(webNative)).rejects.toMatchObject({
      name: "GeolocationError",
      code: "permission_denied",
    })

    getPos.mockImplementationOnce((_success, error) => {
      error?.({ code: 3, message: "Timeout expired" } as GeolocationPositionError)
    })
    await expect(getCurrentPosition(webNative)).rejects.toMatchObject({
      name: "GeolocationError",
      code: "timeout",
    })
  })

  it("throws unsupported when neither native capability nor browser geolocation exists", async () => {
    vi.stubGlobal("navigator", undefined)
    const webNative = createMockNative({ isNative: false, hasGeo: false })
    await expect(getCurrentPosition(webNative)).rejects.toBeInstanceOf(GeolocationError)
    await expect(getCurrentPosition(webNative)).rejects.toMatchObject({ code: "unsupported" })
  })
})

describe("convertCoordinates", () => {
  it("returns unchanged coordinates when source and target systems match", () => {
    const point = { latitude: 39.9087, longitude: 116.3975 }
    expect(convertCoordinates(point, "wgs84", "wgs84")).toEqual(point)
    expect(convertCoordinates(point, "gcj02", "gcj02")).toEqual(point)
    expect(convertCoordinates(point, "bd09", "bd09")).toEqual(point)
  })

  it("converts mainland China coordinates across WGS-84, GCJ-02, and BD-09", () => {
    const wgs = { latitude: 39.9087, longitude: 116.3975 }
    const gcj = convertCoordinates(wgs, "wgs84", "gcj02")
    const bd = convertCoordinates(wgs, "wgs84", "bd09")

    // Known Tiananmen offsets: GCJ-02 shifts ~+0.0014 lat / ~+0.0062 lng; BD-09 shifts further.
    expect(gcj.latitude).toBeCloseTo(39.9101, 3)
    expect(gcj.longitude).toBeCloseTo(116.4037, 3)
    expect(bd.latitude).toBeCloseTo(39.9163, 3)
    expect(bd.longitude).toBeCloseTo(116.4102, 3)

    // Round-trip precision
    const gcjToWgs = convertCoordinates(gcj, "gcj02", "wgs84")
    expect(gcjToWgs.latitude).toBeCloseTo(wgs.latitude, 6)
    expect(gcjToWgs.longitude).toBeCloseTo(wgs.longitude, 6)

    const bdToWgs = convertCoordinates(bd, "bd09", "wgs84")
    expect(bdToWgs.latitude).toBeCloseTo(wgs.latitude, 6)
    expect(bdToWgs.longitude).toBeCloseTo(wgs.longitude, 6)

    const bdToGcj = convertCoordinates(bd, "bd09", "gcj02")
    expect(bdToGcj.latitude).toBeCloseTo(gcj.latitude, 6)
    expect(bdToGcj.longitude).toBeCloseTo(gcj.longitude, 6)
  })

  it("skips the WGS-84 <-> GCJ-02 offset for coordinates outside mainland China", () => {
    const tokyo = { latitude: 35.6762, longitude: 139.6503 }
    expect(convertCoordinates(tokyo, "wgs84", "gcj02")).toEqual(tokyo)
    expect(convertCoordinates(tokyo, "gcj02", "wgs84")).toEqual(tokyo)
  })
})
