import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import { ModuleKind, ScriptTarget, transpileModule } from "typescript"
import { describe, expect, it, vi } from "vitest"

const url = new URL(
  "../../entry/src/main/ets/bridge/capabilities/ImmersiveMaterialCapability.ets",
  import.meta.url
)
const code = transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText

function host(sdkApiVersion: number) {
  const apiAvailable = vi.fn(() => true)
  const uiMaterial = {
    isImmersiveMaterialSupported: vi.fn(() => true),
    getMaterialInfo: vi.fn(() => ({ state: 1 })),
    MaterialState: { DISABLE: 0 },
    MaterialLevel: { EXQUISITE: 2, GENTLE: 1 },
    getGlobalMaterialLevel: vi.fn(() => 1),
  }
  const modules: Record<string, unknown> = {
    "@kit.BasicServicesKit": { deviceInfo: { sdkApiVersion, apiAvailable } },
    "@kit.ArkUI": { uiMaterial },
    "./ArkUITree": { ARK_COMPONENTS: ["Text"] },
    "./NativeCapability": {},
  }
  const exports = {} as {
    ImmersiveMaterialCapability: {
      create():
        | {
            invoke(method: string, payload: object): Promise<unknown>
          }
        | undefined
    }
  }
  runInNewContext(code, { exports, require: (id: string) => modules[id] })
  return { create: exports.ImmersiveMaterialCapability.create, apiAvailable, uiMaterial }
}

describe("Harmony ArkUI registration", () => {
  it.each([12, 19, 24, 25])("does not call API 26 methods on API %i", (api) => {
    const { create, apiAvailable, uiMaterial } = host(api)
    expect(create()).toBeUndefined()
    expect(apiAvailable).not.toHaveBeenCalled()
    expect(uiMaterial.isImmersiveMaterialSupported).not.toHaveBeenCalled()
  })

  it("skips unsupported, disabled and failed system probes", () => {
    const { create, apiAvailable, uiMaterial } = host(26)
    apiAvailable.mockReturnValueOnce(false)
    expect(create()).toBeUndefined()
    uiMaterial.isImmersiveMaterialSupported.mockReturnValueOnce(false)
    expect(create()).toBeUndefined()
    uiMaterial.getMaterialInfo.mockReturnValueOnce({ state: 0 })
    expect(create()).toBeUndefined()
    uiMaterial.getGlobalMaterialLevel.mockImplementationOnce(() => {
      throw new Error("unavailable")
    })
    expect(create()).toBeUndefined()
  })

  it.each([26, 27])(
    "offers native components and panels together on supported API %i",
    async (api) => {
      const { create, uiMaterial } = host(api)
      const capability = create()!
      await expect(capability.invoke("getCapabilities", {})).resolves.toMatchObject({
        supported: true,
        level: "gentle",
        components: ["Text"],
        controls: expect.arrayContaining(["arkui", "tabs", "showMenu"]),
      })
      uiMaterial.isImmersiveMaterialSupported.mockReturnValue(false)
      await expect(capability.invoke("getCapabilities", {})).resolves.toMatchObject({
        supported: false,
        level: "unavailable",
        components: [],
        controls: [],
      })
    }
  )
})
