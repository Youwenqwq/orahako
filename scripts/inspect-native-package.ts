import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { unzipSync, type Unzipped } from "fflate"

export type NativePackageFormat = "apk" | "hap"

export interface InspectNativePackageOptions {
  artifactPath: string
  distDir?: string
  appJson5Path?: string
  reportPath?: string
}

export interface NativePackageReport {
  artifact: string
  format: NativePackageFormat
  sha256: string
  bytes: number
  packagedFiles: number
  webFiles: number
}

interface HarmonyAppIdentity {
  bundleName: string
  versionName: string
  versionCode: number
}

const SIGNING_MATERIAL = /\.(?:p12|pfx|pem|cer|csr|jks|keystore|p7b)$/i
const PWA_EXCLUDED_BASENAMES = new Set([
  "pwa-shell.pack",
  "sw.js",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-192.png",
  "icon-maskable-512.png",
])
const ANDROID_IGNORED_BASENAMES = new Set([
  ".ds_store",
  ".DS_Store",
  "CVS",
  "thumbs.db",
  "picasa.ini",
])
const CAPACITOR_GENERATED_WEB_FILES = new Set(["cordova.js", "cordova_plugins.js"])
const textDecoder = new TextDecoder()

function fail(issues: string[]): never {
  throw new Error(
    `Native package inspection failed:\n${issues.map((issue) => `- ${issue}`).join("\n")}`
  )
}

function formatForArtifact(artifactPath: string): NativePackageFormat {
  const extension = path.extname(artifactPath).toLowerCase()
  if (extension === ".apk") return "apk"
  if (extension === ".hap") return "hap"
  throw new Error(`Unsupported native package extension "${extension}"; expected .apk or .hap`)
}

function fileEntries(entries: Unzipped): Array<[string, Uint8Array]> {
  return Object.entries(entries).filter(([name]) => !name.endsWith("/"))
}

function webPrefix(format: NativePackageFormat): string {
  return format === "apk" ? "assets/public/" : "resources/rawfile/web/"
}

function hasChunk(entries: Array<[string, Uint8Array]>, prefix: string): boolean {
  const chunkPrefix = `${prefix}_next/static/chunks/`
  return entries.some(
    ([name]) =>
      name.startsWith(chunkPrefix) &&
      name.slice(chunkPrefix.length).length > 0 &&
      !name.slice(chunkPrefix.length).includes("/") &&
      name.endsWith(".js")
  )
}

function readDistFiles(distDir: string): Map<string, Buffer> {
  if (!statSync(distDir).isDirectory())
    throw new Error(`Web dist path is not a directory: ${distDir}`)
  const files = new Map<string, Buffer>()

  function visit(directory: string, relativeDirectory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      const relative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(absolute, relative)
      else if (entry.isFile()) files.set(relative, readFileSync(absolute))
    }
  }

  visit(distDir, "")
  return files
}

export function isExcludedFromNativeWeb(format: NativePackageFormat, relative: string): boolean {
  const segments = relative.split("/")
  const basename = segments.at(-1)!
  if (format === "hap") {
    return (
      relative === "types" || relative.startsWith("types/") || PWA_EXCLUDED_BASENAMES.has(basename)
    )
  }

  // Mirrors the project-specific and relevant default patterns in android/app/build.gradle.
  return (
    segments.some((segment) => segment.startsWith(".")) ||
    ANDROID_IGNORED_BASENAMES.has(basename) ||
    PWA_EXCLUDED_BASENAMES.has(basename) ||
    basename.endsWith(".scc") ||
    basename.endsWith("~") ||
    basename.endsWith("pwa-shell.pack")
  )
}

function compareWebFiles(
  format: NativePackageFormat,
  entries: Array<[string, Uint8Array]>,
  distDir: string
): string[] {
  const prefix = webPrefix(format)
  const packaged = new Map(
    entries
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, contents]) => [name.slice(prefix.length), contents] as const)
  )
  const expected = new Map(
    [...readDistFiles(distDir)].filter(([name]) => !isExcludedFromNativeWeb(format, name))
  )
  const issues: string[] = []

  for (const name of [...expected.keys()].sort()) {
    if (!packaged.has(name)) issues.push(`Missing Web file: ${name}`)
  }
  for (const name of [...packaged.keys()].sort()) {
    if (format === "apk" && CAPACITOR_GENERATED_WEB_FILES.has(name)) continue
    if (!expected.has(name)) issues.push(`Unexpected Web file: ${name}`)
  }
  for (const [name, expectedContents] of expected) {
    const packagedContents = packaged.get(name)
    if (packagedContents && !Buffer.from(packagedContents).equals(expectedContents)) {
      issues.push(`Web file content mismatch: ${name}`)
    }
  }
  return issues
}

function stripJsonComments(source: string): string {
  let output = ""
  let quote = ""
  let escaped = false

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    const next = source[index + 1]
    if (quote) {
      output += character
      if (escaped) escaped = false
      else if (character === "\\") escaped = true
      else if (character === quote) quote = ""
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      output += character
    } else if (character === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1
      output += "\n"
    } else if (character === "/" && next === "*") {
      index += 2
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] === "\n") output += "\n"
        index += 1
      }
      index += 1
    } else {
      output += character
    }
  }
  return output
}

function readHarmonyAppIdentity(appJson5Path: string): HarmonyAppIdentity {
  const source = stripJsonComments(readFileSync(appJson5Path, "utf8"))
  const readString = (key: string): string => {
    const match = new RegExp(`(?:["']${key}["']|\\b${key}\\b)\\s*:\\s*["']([^"']*)["']`).exec(
      source
    )
    if (!match) throw new Error(`Missing or invalid ${key} in ${appJson5Path}`)
    return match[1]
  }
  const versionCodeMatch = /(?:["']versionCode["']|\bversionCode\b)\s*:\s*(\d+)/.exec(source)
  if (!versionCodeMatch) throw new Error(`Missing or invalid versionCode in ${appJson5Path}`)

  return {
    bundleName: readString("bundleName"),
    versionName: readString("versionName"),
    versionCode: Number(versionCodeMatch[1]),
  }
}

function inspectHapMetadata(entries: Unzipped, appJson5Path: string): string[] {
  const moduleFile = entries["module.json"]
  if (!moduleFile) return ["Missing required HAP file: module.json"]

  try {
    const moduleJson = JSON.parse(textDecoder.decode(moduleFile)) as {
      app?: Partial<HarmonyAppIdentity> & { buildMode?: unknown; debug?: unknown }
    }
    const expected = readHarmonyAppIdentity(appJson5Path)
    const issues: string[] = []
    if (moduleJson.app?.buildMode !== "release") {
      issues.push(`HAP buildMode must be release, got ${JSON.stringify(moduleJson.app?.buildMode)}`)
    }
    if (moduleJson.app?.debug === true) {
      issues.push("HAP must not be a debug build (app.debug is true)")
    }
    for (const key of ["bundleName", "versionName", "versionCode"] as const) {
      if (moduleJson.app?.[key] !== expected[key]) {
        issues.push(
          `HAP ${key} mismatch: packaged ${JSON.stringify(moduleJson.app?.[key])}, expected ${JSON.stringify(expected[key])}`
        )
      }
    }
    return issues
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)]
  }
}

export function inspectNativePackage(options: InspectNativePackageOptions): NativePackageReport {
  const format = formatForArtifact(options.artifactPath)
  const archive = readFileSync(options.artifactPath)
  const entries = unzipSync(archive)
  const files = fileEntries(entries)
  const signingFiles = files.map(([name]) => name).filter((name) => SIGNING_MATERIAL.test(name))
  if (signingFiles.length > 0) {
    fail([`Signing private key or certificate material detected: ${signingFiles.join(", ")}`])
  }

  const prefix = webPrefix(format)
  const required =
    format === "hap"
      ? ["ets/modules.abc", `${prefix}index.html`, "resources/rawfile/orahako-host-bridge.js"]
      : ["AndroidManifest.xml", `${prefix}index.html`, "assets/orahako-host-bridge.js"]
  const issues = required
    .filter((name) => !entries[name])
    .map((name) => `Missing required ${format.toUpperCase()} file: ${name}`)

  if (format === "apk" && !files.some(([name]) => /^classes(?:\d+)?\.dex$/.test(name))) {
    issues.push("Missing required APK file: classes.dex or classes<N>.dex")
  }
  if (!hasChunk(files, prefix)) {
    issues.push(`Missing required ${format.toUpperCase()} file: ${prefix}_next/static/chunks/*.js`)
  }
  if (format === "hap") {
    issues.push(
      ...inspectHapMetadata(
        entries,
        options.appJson5Path ?? path.resolve("harmony/AppScope/app.json5")
      )
    )
  }
  if (options.distDir) issues.push(...compareWebFiles(format, files, options.distDir))
  if (issues.length > 0) fail(issues)

  const report: NativePackageReport = {
    artifact: options.artifactPath,
    format,
    sha256: createHash("sha256").update(archive).digest("hex"),
    bytes: archive.byteLength,
    packagedFiles: files.length,
    webFiles: files.filter(([name]) => name.startsWith(prefix)).length,
  }
  if (options.reportPath) {
    mkdirSync(path.dirname(path.resolve(options.reportPath)), { recursive: true })
    writeFileSync(options.reportPath, `${JSON.stringify(report, null, 2)}\n`)
  }
  return report
}

function usage(): string {
  return [
    "Usage: pnpm run inspect:package -- <artifact.apk|artifact.hap> [options]",
    "",
    "Options:",
    "  --dist <dir>       Compare packaged Web assets with the static export",
    "  --report <path>    Write the JSON report to a file",
    "  --app-json5 <path> Override harmony/AppScope/app.json5 for HAP inspection",
  ].join("\n")
}

function parseCliArgs(args: string[]): InspectNativePackageOptions | undefined {
  const normalizedArgs = args[0] === "--" ? args.slice(1) : args
  if (normalizedArgs.includes("--help") || normalizedArgs.includes("-h")) return undefined
  const [artifactPath, ...flags] = normalizedArgs
  if (!artifactPath || artifactPath.startsWith("--")) {
    throw new Error(`An .apk or .hap artifact path is required\n${usage()}`)
  }
  const options: InspectNativePackageOptions = { artifactPath }
  const destinations = {
    "--dist": "distDir",
    "--report": "reportPath",
    "--app-json5": "appJson5Path",
  } as const

  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index]
    const value = flags[index + 1]
    if (!(flag in destinations) || !value) throw new Error(`Invalid arguments\n${usage()}`)
    const key = destinations[flag as keyof typeof destinations]
    options[key] = value
  }
  return options
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  try {
    const options = parseCliArgs(process.argv.slice(2))
    if (!options) {
      console.log(usage())
    } else {
      const report = inspectNativePackage(options)
      console.log(JSON.stringify(report, null, 2))
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
