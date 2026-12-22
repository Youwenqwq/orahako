import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { strToU8, zipSync } from "fflate"
import { afterEach, describe, expect, it } from "vitest"
import {
  inspectNativePackage,
  type InspectNativePackageOptions,
  type NativePackageFormat,
} from "./inspect-native-package"

const APP_IDENTITY = {
  bundleName: "me.uwen.orahako",
  versionName: "0.1.0",
  versionCode: 1000000,
}
const tempDirs: string[] = []

type TextFiles = Record<string, string>

function hapFiles(): TextFiles {
  return {
    "module.json": JSON.stringify({ app: { ...APP_IDENTITY, buildMode: "release", debug: false } }),
    "ets/modules.abc": "compiled-hap-module",
    "resources/rawfile/web/index.html": "<h1>current</h1>",
    "resources/rawfile/web/_next/static/chunks/main.js": "console.log('hap')",
    "resources/rawfile/orahako-host-bridge.js": "window.__ORAHAKO_NATIVE_HOST__ = {}",
  }
}

function apkFiles(): TextFiles {
  return {
    "AndroidManifest.xml": "binary-android-manifest",
    "classes.dex": "compiled-android-bytecode",
    "assets/public/index.html": "<h1>current</h1>",
    "assets/public/_next/static/chunks/main.js": "console.log('apk')",
    "assets/orahako-host-bridge.js": "window.__ORAHAKO_NATIVE_HOST__ = {}",
  }
}

function makeTempDir(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "orahako-package-inspector-"))
  tempDirs.push(directory)
  return directory
}

function makeFixture(
  format: NativePackageFormat,
  files: TextFiles = format === "hap" ? hapFiles() : apkFiles(),
  appIdentity = APP_IDENTITY
) {
  const root = makeTempDir()
  const artifactPath = path.join(root, `fixture.${format}`)
  const archive = zipSync(
    Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, strToU8(contents)]))
  )
  writeFileSync(artifactPath, archive)
  const appJson5Path = path.join(root, "app.json5")
  writeFileSync(appJson5Path, JSON.stringify({ app: appIdentity }))
  return {
    root,
    artifactPath,
    appJson5Path,
    bytes: archive.byteLength,
    sha256: createHash("sha256").update(archive).digest("hex"),
  }
}

function inspectFixture(
  fixture: ReturnType<typeof makeFixture>,
  options: Partial<InspectNativePackageOptions> = {}
) {
  return inspectNativePackage({
    artifactPath: fixture.artifactPath,
    appJson5Path: fixture.appJson5Path,
    ...options,
  })
}

function writeDist(root: string, files: TextFiles): string {
  const distDir = path.join(root, "dist")
  for (const [name, contents] of Object.entries(files)) {
    const target = path.join(distDir, name)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  return distDir
}

function inspectionError(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    return error as Error
  }
  throw new Error("Expected package inspection to fail")
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("native package inspection", () => {
  it("accepts a valid HAP and reports its SHA-256 and file counts", () => {
    const files = hapFiles()
    const fixture = makeFixture("hap", files)

    expect(inspectFixture(fixture)).toEqual({
      artifact: fixture.artifactPath,
      format: "hap",
      sha256: fixture.sha256,
      bytes: fixture.bytes,
      packagedFiles: Object.keys(files).length,
      webFiles: 2,
    })
  })

  it("accepts a valid APK and reports its SHA-256 and file counts", () => {
    const files = apkFiles()
    const fixture = makeFixture("apk", files)

    expect(inspectFixture(fixture)).toEqual({
      artifact: fixture.artifactPath,
      format: "apk",
      sha256: fixture.sha256,
      bytes: fixture.bytes,
      packagedFiles: Object.keys(files).length,
      webFiles: 2,
    })
  })

  it("accepts numbered Android multidex files", () => {
    const files = apkFiles()
    delete files["classes.dex"]
    files["classes2.dex"] = "compiled-android-bytecode"
    const fixture = makeFixture("apk", files)

    expect(inspectFixture(fixture).format).toBe("apk")
  })

  it("rejects signing materials and lists every offending path", () => {
    const files = hapFiles()
    files["secrets/release.p12"] = "private-key"
    files["android/app/release.jks"] = "keystore"
    const fixture = makeFixture("hap", files)

    const error = inspectionError(() => inspectFixture(fixture))
    expect(error.message).toContain("Signing private key or certificate material detected")
    expect(error.message).toContain("secrets/release.p12")
    expect(error.message).toContain("android/app/release.jks")
  })

  it.each([
    ["hap", "ets/modules.abc"],
    ["hap", "resources/rawfile/orahako-host-bridge.js"],
    ["apk", "AndroidManifest.xml"],
    ["apk", "classes.dex"],
    ["apk", "assets/orahako-host-bridge.js"],
  ] as const)("rejects a %s missing %s", (format, missing) => {
    const files = format === "hap" ? hapFiles() : apkFiles()
    delete files[missing]
    const fixture = makeFixture(format, files)

    expect(() => inspectFixture(fixture)).toThrow(missing)
  })

  it.each(["hap", "apk"] as const)("rejects a %s without a Next.js chunk", (format) => {
    const files = format === "hap" ? hapFiles() : apkFiles()
    const chunk = Object.keys(files).find((name) => name.includes("_next/static/chunks/"))!
    delete files[chunk]
    const fixture = makeFixture(format, files)

    expect(() => inspectFixture(fixture)).toThrow("_next/static/chunks/*.js")
  })

  it("accepts matching HAP Web assets while excluding dist/types and PWA assets like sync-harmony", () => {
    const files = {
      ...hapFiles(),
      "resources/rawfile/web/icons/icon.svg": "<svg>kept</svg>",
    }
    const fixture = makeFixture("hap", files)
    const distDir = writeDist(fixture.root, {
      "index.html": "<h1>current</h1>",
      "_next/static/chunks/main.js": "console.log('hap')",
      "types/routes.d.ts": "export type Route = string",
      "pwa-shell.pack": "pwa-cache",
      "sw.js": "service-worker",
      "icons/icon-192.png": "excluded",
      "icons/icon-512.png": "excluded",
      "icons/icon-maskable-192.png": "excluded",
      "icons/icon-maskable-512.png": "excluded",
      "icons/icon.svg": "<svg>kept</svg>",
    })

    expect(inspectFixture(fixture, { distDir }).webFiles).toBe(3)
  })

  it("uses the real AAPT exclusions without excluding the whole icons directory", () => {
    const files = {
      ...apkFiles(),
      "assets/public/icons/icon.svg": "<svg>kept</svg>",
    }
    const fixture = makeFixture("apk", files)
    const distDir = writeDist(fixture.root, {
      "index.html": "<h1>current</h1>",
      "_next/static/chunks/main.js": "console.log('apk')",
      "pwa-shell.pack": "pwa-cache",
      "sw.js": "service-worker",
      "icons/icon-192.png": "excluded",
      "icons/icon-512.png": "excluded",
      "icons/icon-maskable-192.png": "excluded",
      "icons/icon-maskable-512.png": "excluded",
      "icons/icon.svg": "<svg>kept</svg>",
    })

    expect(inspectFixture(fixture, { distDir }).webFiles).toBe(3)
  })

  it("rejects stale Web files left in the package", () => {
    const files = {
      ...apkFiles(),
      "assets/public/stale.js": "old-build",
    }
    const fixture = makeFixture("apk", files)
    const distDir = writeDist(fixture.root, {
      "index.html": "<h1>current</h1>",
      "_next/static/chunks/main.js": "console.log('apk')",
    })

    expect(() => inspectFixture(fixture, { distDir })).toThrow("Unexpected Web file: stale.js")
  })

  it("allows Capacitor-generated cordova shim files in APKs but rejects them in HAPs", () => {
    const apkFixture = makeFixture("apk", {
      ...apkFiles(),
      "assets/public/cordova.js": "// capacitor shim",
      "assets/public/cordova_plugins.js": "// capacitor shim",
    })
    const apkDistDir = writeDist(apkFixture.root, {
      "index.html": "<h1>current</h1>",
      "_next/static/chunks/main.js": "console.log('apk')",
    })
    expect(() => inspectFixture(apkFixture, { distDir: apkDistDir })).not.toThrow()

    const hapFixture = makeFixture("hap", {
      ...hapFiles(),
      "resources/rawfile/web/cordova.js": "// unexpected",
    })
    const hapDistDir = writeDist(hapFixture.root, {
      "index.html": "<h1>current</h1>",
      "_next/static/chunks/main.js": "console.log('hap')",
    })
    expect(() => inspectFixture(hapFixture, { distDir: hapDistDir })).toThrow(
      "Unexpected Web file: cordova.js"
    )
  })

  it("rejects Web files missing from the package", () => {
    const fixture = makeFixture("hap")
    const distDir = writeDist(fixture.root, {
      "index.html": "<h1>current</h1>",
      "_next/static/chunks/main.js": "console.log('hap')",
      "about/index.html": "<h1>about</h1>",
    })

    expect(() => inspectFixture(fixture, { distDir })).toThrow("Missing Web file: about/index.html")
  })

  it("rejects Web files whose bytes differ from dist", () => {
    const fixture = makeFixture("apk")
    const distDir = writeDist(fixture.root, {
      "index.html": "<h1>new build</h1>",
      "_next/static/chunks/main.js": "console.log('apk')",
    })

    expect(() => inspectFixture(fixture, { distDir })).toThrow(
      "Web file content mismatch: index.html"
    )
  })

  it.each([
    ["bundleName", { bundleName: "me.uwen.other" }, "HAP bundleName mismatch"],
    ["versionName", { versionName: "9.9.9" }, "HAP versionName mismatch"],
    ["versionCode", { versionCode: 2000000 }, "HAP versionCode mismatch"],
  ])("rejects a HAP whose %s differs from app.json5", (_key, override, message) => {
    const fixture = makeFixture("hap", hapFiles(), { ...APP_IDENTITY, ...override })

    expect(() => inspectFixture(fixture)).toThrow(message)
  })

  it.each([
    ["debug buildMode", { buildMode: "debug", debug: false }, "HAP buildMode must be release"],
    ["missing buildMode", { buildMode: undefined, debug: false }, "HAP buildMode must be release"],
    ["debug flag", { buildMode: "release", debug: true }, "HAP must not be a debug build"],
  ])("rejects a non-release HAP: %s", (_label, appOverride, message) => {
    const files = hapFiles()
    files["module.json"] = JSON.stringify({
      app: { ...APP_IDENTITY, ...appOverride },
    })
    const fixture = makeFixture("hap", files)

    expect(() => inspectFixture(fixture)).toThrow(message)
  })

  it("writes the successful JSON report to the requested path", () => {
    const fixture = makeFixture("apk")
    const reportPath = path.join(fixture.root, "reports", "apk.json")

    const report = inspectFixture(fixture, { reportPath })

    expect(JSON.parse(readFileSync(reportPath, "utf8"))).toEqual(report)
  })
})
