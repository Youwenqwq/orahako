import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import "./build-harmony-bridge"
import { isExcludedFromNativeWeb } from "./inspect-native-package"

const repoRoot = fileURLToPath(new URL("..", import.meta.url))
const source = path.join(repoRoot, "dist")
const output = path.join(repoRoot, "harmony/entry/src/main/resources/rawfile/web")

await rm(output, { recursive: true, force: true })
await mkdir(path.dirname(output), { recursive: true })
// Keep the packaged release identity independent of the active OTA web bundle.
const { version } = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"))
await writeFile(path.join(path.dirname(output), "orahako-release.txt"), version)
await cp(source, output, {
  recursive: true,
  filter: (entry) => {
    const relative = path.relative(source, entry)
    if (!relative) return true
    return !isExcludedFromNativeWeb("hap", relative.split(path.sep).join("/"))
  },
})
console.log(`Synced ${path.relative(repoRoot, source)} -> ${path.relative(repoRoot, output)}`)
