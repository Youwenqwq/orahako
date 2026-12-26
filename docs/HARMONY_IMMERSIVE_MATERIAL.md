# HarmonyOS 沉浸光感插件接口（实验）

`native.immersive-material@1` 只在具备该能力的 HarmonyOS 壳上注册。需要 API 26.0.0 及以上、设备支持系统材质且应用未禁用材质。当前工程目标 SDK 26.0.1，最低版本仍为 API 12。没有新增系统权限。

- API 12–25、缺少桥接接口的旧壳或材质探测失败时，不注册任何插件 ArkUI 能力。即使组件未设置 `systemMaterial` 也不能调用。应用保留默认导航和普通插件。
- 在鸿蒙端，声明此能力的外部 `theme` 依赖该接口。不可用时，宿主拒绝安装或启用，冷启动跳过已安装主题的脚本和样式。插件列表保留安装记录并标为「当前不可用」。重新支持后按原启用偏好加载。
- 普通 `feature` 插件仍可在缺少该能力时使用网页回退。Android、Web 端不提供此原生接口。

## 接入前提

需要使用本分支编译的 HarmonyOS 壳，并在 API 26 及以上、设备实际支持沉浸光感的环境运行。插件 ZIP 不能为旧版壳补充 ArkUI 实现。

鸿蒙专属插件不属于通用 Web、Android 插件市场包。后续如单独发布或提 PR，应将本页和 SDK 中的源代码一起带入目标插件仓库；本 PR 不新增可安装演示插件。

## 插件接入

在插件 manifest 声明 `"nativeCapabilities": ["native.immersive-material@1"]`，并在 manifest 和 `definePlugin` 中注入 `native`、`ui`。先将 [material-sdk](../harmony/material-sdk/index.tsx) 和 [client.ts](../harmony/material-sdk/client.ts) 复制到插件源码目录，例如 `harmony-material-sdk/`；辅助代码由打包器随插件打包，`react`、`@orahako/sdk` 使用宿主模块。

```tsx
import { createMaterialClient, createNativeChrome } from "./harmony-material-sdk"

// definePlugin.apply(ctx) 内
const client = createMaterialClient(ctx.native)
if (!client) return
ctx.effect(() => () => client.dispose())
ctx.ui.registerTheme({
  id: "immersive",
  name: "鸿蒙 · 沉浸光感",
  css: ":root { --radius: 1.15rem; }",
  nativeAppearance: { chrome: createNativeChrome(client) },
})
```

普通功能插件可以仅使用面板和控件，无需注册主题。用页面的 `inject` 传递 client；在页面卸载时调用 `client.dismiss()` 关闭本客户端发起的弹层。插件停用或卸载时调用 `client.dispose()` 清理控件与事件。

```tsx
<NativeMaterialView
  client={client}
  options={{ kind: "toggle", labels: ["开启提醒"], value: Number(enabled) }}
  onChange={(value) => setEnabled(Boolean(value))}
  fallback={
    <input
      type="checkbox"
      checked={enabled}
      onChange={(e) => setEnabled(e.target.checked)}
      aria-label="开启提醒"
    />
  }
/>
```

## 组合原生 ArkUI

ZIP 插件可以使用 `ArkUIView` 将组件树交给 ArkTS 渲染，不依赖主题。先通过 `(await client.getCapabilities()).components` 检查所需组件。更新树时传入新对象，保持外层组件、label 和材质参数稳定，SDK 会更新原来的原生视图。不要在树中传函数，用节点 key 接收事件。

```tsx
import { ArkUIView, type MaterialClient } from "./harmony-material-sdk"
import { useState } from "react"

function Counter({ client }: { client: MaterialClient }) {
  const [value, setValue] = useState(40)
  return (
    <ArkUIView
      client={client}
      label="进度"
      style={{ height: 88 }}
      tree={{
        type: "Column",
        key: "group",
        space: 8,
        width: "100%",
        children: [
          { type: "Button", key: "step", text: "增加 10%", systemMaterial: true },
          { type: "Progress", key: "progress", width: "100%", value },
        ],
      }}
      onEvent={(key) => {
        if (key === "step") setValue((n) => Math.min(100, n + 10))
      }}
      fallback={<button onClick={() => setValue((n) => Math.min(100, n + 10))}>{value}%</button>}
    />
  )
}
```

- 容器：Column、Row、Stack。叶节点：Text、Button、Progress、Toggle、Slider。尺寸用 vp 数值或 `"100%"`，字体大小用 fp，颜色为 #RRGGBB 或 #AARRGGBB。节点属性见 [ArkNode](../harmony/material-sdk/client.ts)。
- 每棵树最多 64 个节点，深度最多 8 层。key 在树内唯一，只用英文、数字、下划线、点和连字符，最长 48 个字符。Button 回传 1，Toggle 回传 0/1，Slider 回传 0–100。Progress 的取值为 0–100。请为整个视图预留足够高度。
- 需要使用其他 DevEco Studio 原生组件或 ArkTS API 时，在 [ArkUITree.ets](../harmony/entry/src/main/ets/bridge/capabilities/ArkUITree.ets) 登记类型、校验属性，在 [PluginArkUI.ets](../harmony/entry/src/main/ets/pages/PluginArkUI.ets) 引用自定义 `.ets` 组件、绑定事件 `this.emit(key, value)`，同步 SDK 的 ArkNode 类型，重新编译 HAP。可以参考 Progress 分支。ZIP 中的 JS 运行在 ArkWeb，不能直接导入 `@kit.ArkUI` 或执行任意 `.ets`。

## 接口与限制

| 接口                                  | 行为                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `getCapabilities()`                   | 返回 `supported`、`level`、`controls`、`components`。档位为 exquisite / gentle / smooth 或 unavailable。                                                           |
| `showMenu`、`showDialog`、`showSheet` | 传入 `{ labels, title?, message?, ...options }`，返回选项下标，取消返回 `null`。菜单只显示选项。宿主一次只允许一个面板，后台或占用时拒绝新调用，调用方需处理异常。 |
| `dismiss()`、`dispose()`              | 关闭该客户端的面板；释放时还会移除订阅和视图。宿主退后台关闭面板，重新加载页面时释放视图。                                                                         |
| `NativeMaterialView`                  | `toggle` 取 0/1，`slider` 取 0–100 整数，`select` 取选项下标。传入 `style` 调整尺寸，`onChange` 更新值。未就绪时显示 `fallback`，3.5 秒后放弃本次挂载。            |
| `createNativeChrome(client)`          | 默认外壳在移动端传入标签、选中下标和回调。支持底部横向浮动 Tabs、Navigation 标题栏返回和更多菜单。导航行为仍由外壳决定。                                           |

- 选项 1–8 项，每项最多 48 个 UTF-16 码元；标题不超过 80，正文不超过 600。全页最多注册 24 个原生视图。面板用于短内容，避免在小屏展示长列表或长正文。
- 可选参数：`thickness` 为 0–4（极薄至极厚），`shadow`、`invert`、`interactive`、`light` 分别请求阴影、反色、交互形变、触摸流光。具体支持取决于组件与系统。弹出时的边缘流光与触摸流光是不同效果，前者由系统控制。
- `uiMaterial.getGlobalMaterialLevel()` 反映固定算力档位。系统自行适配用户光感设置和空间动效，插件不读取或覆盖用户的系统偏好。普通 DOM 卡片不能直接应用 ArkUI 材质，普通 CSS 只负责常规网页配色和排版。
- 内嵌控件经 ArkWeb 同层渲染，使用 `createView`、`updateView`、`releaseView` 与 `ready/change` 事件。插件无需操作宿主 DOM。请勿把普通网页滤镜视为系统效果。同层纹理无法可靠采样下方网页内容。默认外壳的悬浮 Tabs 改用 ArkWeb 上方的独立 ArkUI 图层，由系统绘制磨砂材质、阴影和底部渐变。一个页面最多使用一个悬浮底栏。网页弹层遮住导航中心时，SDK 隐藏该原生层。动效强度及帧率需在目标设备复核。
- Android、Web 和不支持的旧壳不注册该能力。插件应在 `createMaterialClient` 返回空值时跳过原生功能；声明该能力不等于设备支持。启用主题前后均应允许用户返回默认外观。

## 验收

在支持设备上用目标插件检查冷启动、连续切换页面、横竖屏、深浅色、弹层取消与切后台、插件停用及重启。真机还需对照系统光感设置检查菜单弹出时的边缘流光、触摸形变、底部导航背景与滚动帧率。低版本设备检查未声明能力时仍可正常启动。

参考：[华为沉浸光感简介](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-immersive-light-sense-overview)、[组件适配](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-immersive-light-sense-component-adaptation)、[ArkWeb 同层渲染](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/web-same-layer)。
