import { spawnSync } from "node:child_process"
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { ALLOWED_HOSTS } from "../website/edge-functions/api/proxy.js"

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("The macOS application must be built on Apple Silicon.")
}

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const build = join(root, "macos", "build")
const appName = "酸橙盒"
const executable = "Orahako"
const bundleId = "me.uwen.orahako.macos"
const minimumOS = "14.4"
const output = process.env.MACOS_APP_OUTPUT_DIR
const destination = join(output ? resolve(root, output) : build, `${appName}.app`)
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"))
const bundleVersion = version.split("-")[0]
const identity = process.env.MACOS_CODESIGN_IDENTITY || "YSU Client Local Signing"
// These upstream services actually require HTTP. Do not disable ATS globally.
const httpHosts = [
  "202.206.247.49",
  "xgxt.ysu.edu.cn",
  "api.app.zanao.com",
  "b1.cdn.zanao.com",
  "b2.cdn.zanao.com",
  "thirdwx.qlogo.cn",
]

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", ...options })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`${command} exited with ${result.status ?? result.signal}`)
  return result.stdout
}

if (identity === "-")
  throw new Error("Use a persistent macOS signing identity, not ad-hoc signing.")
const identities = run("security", ["find-identity", "-v", "-p", "codesigning"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
})
if (
  !identities.split("\n").some((line) => {
    const match = /^\s*\d+\) ([0-9A-F]{40}) "(.*)"$/.exec(line)
    return match && (match[1] === identity || match[2] === identity)
  })
) {
  throw new Error(
    `No valid macOS signing identity: ${identity}. Set MACOS_CODESIGN_IDENTITY to an installed code-signing identity.`
  )
}

// Invoke Next directly: the Web-only postbuild service-worker files are not packaged on Mac.
run("pnpm", ["exec", "next", "build"], {
  env: {
    ...process.env,
    APP_DEPLOYMENT: "macos",
    APP_BASE_PATH: "",
    NEXT_TELEMETRY_DISABLED: "1",
  },
})
await stat(join(root, "dist", "index.html"))
await mkdir(build, { recursive: true })
if (output) await mkdir(dirname(destination), { recursive: true })
const staging = await mkdtemp(join(dirname(destination), ".stage-"))
try {
  const app = join(staging, `${appName}.app`)
  const contents = join(app, "Contents")
  const resources = join(contents, "Resources")
  const binaries = join(contents, "MacOS")
  await mkdir(resources, { recursive: true })
  await mkdir(binaries)
  await cp(join(root, "dist"), join(resources, "Web"), { recursive: true })
  await cp(join(root, "LICENSE"), join(resources, "LICENSE"))
  await writeFile(
    join(resources, "native-allowed-hosts.json"),
    JSON.stringify([...ALLOWED_HOSTS].sort())
  )

  const httpExceptions = httpHosts
    .map(
      (host) =>
        `    <key>${host}</key><dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>`
    )
    .join("\n")
  const info = join(contents, "Info.plist")
  await writeFile(
    info,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleDisplayName</key><string>${appName}</string>
  <key>CFBundleName</key><string>${appName}</string>
  <key>CFBundleExecutable</key><string>${executable}</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>${bundleVersion}</string>
  <key>CFBundleVersion</key><string>${bundleVersion}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>${minimumOS}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.education</string>
  <key>NSAppTransportSecurity</key><dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key><dict>
${httpExceptions}
    </dict>
  </dict>
</dict></plist>
`
  )

  const iconset = join(staging, "AppIcon.iconset")
  await mkdir(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale)
      const suffix = scale === 1 ? "" : "@2x"
      run(
        "sips",
        [
          "-z",
          pixels,
          pixels,
          join(root, "assets", "icon-only.png"),
          "--out",
          join(iconset, `icon_${size}x${size}${suffix}.png`),
        ],
        { stdio: "ignore" }
      )
    }
  }
  run("iconutil", ["-c", "icns", "-o", join(resources, "AppIcon.icns"), iconset])

  const sourcesDir = join(root, "macos", "Sources")
  const sources = (await readdir(sourcesDir)).filter((file) => file.endsWith(".swift")).sort()
  run("xcrun", [
    "swiftc",
    "-swift-version",
    "5",
    "-O",
    "-target",
    `arm64-apple-macos${minimumOS}`,
    "-module-cache-path",
    join(build, "ModuleCache"),
    "-module-name",
    "OrahakoMac",
    ...sources.map((file) => join(sourcesDir, file)),
    "-o",
    join(binaries, executable),
  ])
  run("plutil", ["-lint", info])
  run("codesign", ["--force", "--sign", identity, "--identifier", bundleId, app])
  run("codesign", ["--verify", "--strict", app])

  const existing = await stat(destination).catch((error) => {
    if (error.code !== "ENOENT") throw error
  })
  if (!existing) {
    await rename(app, destination)
  } else {
    const existingId = run(
      "plutil",
      [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        "-o",
        "-",
        join(destination, "Contents", "Info.plist"),
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
    ).trim()
    if (existingId !== bundleId)
      throw new Error(`Refusing to replace unrelated app at ${destination}`)
    const previous = join(staging, "previous.app")
    await rename(destination, previous)
    try {
      await rename(app, destination)
    } catch (error) {
      await rename(previous, destination)
      throw error
    }
  }
  console.log(`Built ${version}: ${destination}`)
} finally {
  await rm(staging, { recursive: true, force: true })
}
