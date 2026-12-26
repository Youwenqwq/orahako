import { useEffect, useState } from "react"
import { definePlugin, validatePluginManifest } from "@orahako/sdk"
import { Button } from "@orahako/ui-primitives"
import { Sparkles } from "lucide-react"
import {
  ArkUIView,
  createMaterialClient,
  createNativeChrome,
  NativeMaterialView,
  type MaterialClient,
  type MaterialSupport,
  type MaterialOptions,
} from "../../../material-sdk"
import manifest from "../manifest.json"

const css = `
:root {
  --background: #f1f3f5; --card: #fff; --foreground: #191919;
  --primary: #0a59f7; --primary-foreground: white; --radius: 1.15rem;
  --font-sans: "HarmonyOS Sans SC", "HarmonyOS Sans", system-ui, sans-serif;
}
:root.dark {
  --background: #000; --card: #1f1f1f; --foreground: #f1f3f5;
  --primary: #5291ff; --primary-foreground: #000;
}
`

function Demo({ client }: { client: MaterialClient }) {
  const [level, setLevel] = useState<MaterialSupport["level"]>()
  const [light, setLight] = useState(1)
  const [density, setDensity] = useState(2)
  const [volume, setVolume] = useState(40)
  const [result, setResult] = useState("")
  const options: MaterialOptions = {
    thickness: density as MaterialOptions["thickness"],
    light: !!light,
    interactive: true,
  }
  const thickness = ["极薄", "薄", "常规", "厚", "极厚"]
  const device = { exquisite: "精致", gentle: "柔和", smooth: "流畅", unavailable: "不支持" }
  useEffect(() => {
    let open = true
    void client
      .getCapabilities()
      .then((s) => {
        if (open) setLevel(s.level)
      })
      .catch(() => {
        if (open) setLevel("unavailable")
      })
    return () => {
      open = false
      void client.dismiss().catch(() => {})
    }
  }, [client])
  async function show(method: "showDialog" | "showMenu" | "showSheet") {
    const labels = method === "showMenu" ? ["今日课表", "近期考试", "本学期成绩"] : ["知道了"]
    try {
      const index = await client[method]({
        ...options,
        title: "沉浸光感",
        message: "轻触按钮，观察系统提供的光影与形变反馈。",
        labels,
      })
      setResult(index === null ? "已关闭" : labels[index])
    } catch {
      setResult("暂时无法打开，请关闭其他原生面板后重试。")
    }
  }
  return (
    <div className="space-y-5">
      <section className="space-y-2 rounded-3xl bg-card p-5">
        <p className="text-sm text-muted-foreground">设备材质等级（算力档位）</p>
        <h2 className="text-3xl font-bold">{level ? device[level] : "正在读取"}</h2>
        <p className="text-sm text-muted-foreground">
          这是设备的固定档位。实际效果跟随系统光感设置和深浅色模式。
        </p>
      </section>
      <section className="divide-y divide-border rounded-3xl bg-card px-4">
        <div className="relative flex min-h-16 items-center justify-between">
          <span>触摸流光</span>
          <NativeMaterialView
            client={client}
            options={{ kind: "toggle", value: light, labels: ["触摸流光"] }}
            style={{ width: 66 }}
            onChange={setLight}
            fallback={
              <input
                type="checkbox"
                checked={!!light}
                aria-label="触摸流光"
                onChange={(e) => setLight(+e.target.checked)}
              />
            }
          />
        </div>
        <div className="relative flex min-h-16 items-center justify-between">
          <span>材质厚度</span>
          <NativeMaterialView
            client={client}
            options={{ kind: "select", value: density, labels: thickness }}
            style={{ width: 126 }}
            onChange={setDensity}
            fallback={
              <select
                aria-label="材质厚度"
                value={density}
                onChange={(e) => setDensity(+e.target.value)}
              >
                {thickness.map((t, i) => (
                  <option key={t} value={i}>
                    {t}
                  </option>
                ))}
              </select>
            }
          />
        </div>
        <div className="relative py-3">
          <span>滑块体验 · {volume}%</span>
          <NativeMaterialView
            client={client}
            options={{ kind: "slider", value: volume, labels: ["滑块体验"], ...options }}
            onChange={setVolume}
            fallback={
              <input
                type="range"
                className="w-full"
                aria-label="滑块体验"
                value={volume}
                onChange={(e) => setVolume(+e.target.value)}
              />
            }
          />
        </div>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">空间动效</h2>
        <div className="grid grid-cols-3 gap-2">
          <Button className="rounded-full" onClick={() => void show("showMenu")}>
            菜单
          </Button>
          <Button className="rounded-full" onClick={() => void show("showDialog")}>
            对话框
          </Button>
          <Button className="rounded-full" onClick={() => void show("showSheet")}>
            半模态
          </Button>
        </div>
        <ArkUIView
          client={client}
          label="原生组件组合"
          style={{ height: 88 }}
          tree={{
            type: "Column",
            key: "group",
            space: 8,
            width: "100%",
            children: [
              {
                type: "Row",
                key: "row",
                space: 12,
                children: [
                  { type: "Text", key: "label", text: "ArkUI · " + volume + "%" },
                  {
                    type: "Button",
                    key: "step",
                    text: "增加 10%",
                    width: 112,
                    systemMaterial: true,
                    fontColor: "#5291FF",
                  },
                ],
              },
              { type: "Progress", key: "progress", width: "100%", value: volume },
            ],
          }}
          onEvent={(key) => {
            if (key === "step") setVolume((n) => (n + 10) % 101)
          }}
          fallback={<span>原生组件组合不可用</span>}
        />
        <p role="status" className="text-sm text-muted-foreground">
          {result || "在外观设置中选用此主题，体验原生导航。"}
        </p>
      </section>
    </div>
  )
}

export default definePlugin({
  manifest: validatePluginManifest(manifest),
  inject: ["ui", "native"] as const,
  apply(ctx) {
    const client = createMaterialClient(ctx.native)
    if (!client) return
    ctx.effect(() => () => client.dispose())
    ctx.ui.registerTheme({
      id: "immersive",
      name: manifest.name,
      css,
      nativeAppearance: { chrome: createNativeChrome(client) },
    })
    ctx.ui.registerPage(
      { id: "preview", title: "沉浸光感", requiresProvider: false, inject: () => ({ client }) },
      Demo
    )
    ctx.ui.registerNavigation({
      id: "preview",
      title: "沉浸光感",
      page: "preview",
      icon: Sparkles,
      group: "plugins",
    })
  },
})
