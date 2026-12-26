# Orahako API v1 插件组合架构

Orahako 是由微内核插件组合成的应用，而不是由固定 Next.js 页面控制的功能集合。内核负责 composition、插件生命周期与按需激活、外部 ZIP、恢复和通用 Native bridge；服务、界面、Provider 与业务功能都由可替换包提供。插件与应用同权，不构成安全沙箱。

本文描述 API v1 当前契约，内核仅加载 `apiVersion: 1` 的插件包。

## 包拓扑与依赖边界

API v1 Workspace 包位于 `packages/<group>/<package>`，各自拥有 `tsconfig.json` 和封闭的 `exports`。插件包之间不导入运行时值，可以用 `import type` 共享类型。包内不使用 `@/` 宿主别名、跨包私有路径或 `next/*`。

```text
app/                              静态根入口：layout.tsx、page.tsx、manifest.ts
packages/core/sdk                 @orahako/sdk：API、清单、SlotMap、Bundle、市场协议
packages/core/cli                 @orahako/cli：独立插件打包器与 CLI
packages/core/kernel              @orahako/kernel：PluginHost、ZIP、IndexedDB、恢复
packages/core/ui-primitives       @orahako/ui-primitives：无状态 UI 原语
packages/runtime/{slots,router,ui,i18n,settings,storage,http,native,packages}
packages/edu/{sdk,runtime,kit}    @orahako/academic-sdk 及可选教务运行时和无 React 算法
packages/client/*                 Shell、设置、资料、管理器、激活、更新、主题等
packages/plugins/*                Provider、横切插件和自治业务插件
packages/bundle/{platform,academic,ysu}
```

`@orahako/sdk` 是通用契约；`@orahako/academic-sdk` 定义可选教务契约。`@orahako/kernel` 不导入默认 Shell、学校 Provider、教务服务或业务插件。唯一的 `ui-renderer` 位于 [`packages/runtime/slots/src/renderer.tsx`](packages/runtime/slots/src/renderer.tsx)，负责把 ObservableSource 接入 React。

## 三层 Bundle 与可选教务

[`app/composition/source.ts`](app/composition/source.ts) 用 `composeBundles` 按 `platform → academic → ysu` 组装 `AppComposition`，再应用部署配置层。Bundle 只声明插件行、默认值、原生能力、应用身份与市场等数据；`CompositionSource` 单独传入可执行插件、`appVersion` 和 `appBuild`，由 `PluginHost` 启动。

- `platform` 选择通用运行时与客户端插件，包括默认 Shell、设置和插件管理器。
- `academic` 增加 `providers`、`session`、`provider`、`query` 等教务服务，以及认证、总览和教务功能插件。
- `ysu` 增加燕山大学 Provider，设置默认学校、应用身份和市场，并补充部署配置。

非教务应用只需选择 `platform`（可选配自己的 Shell 和功能插件），不应叠加 `academic` 或依赖它的 `ysu`。通用插件必须能在没有 `provider`、`session`、`query` 的情况下启动。层可插入条目、替换整份插件配置或停用条目，不会删除条目；重复条目和未知 patch ID 会报错。

Web 部署按需插入 Activation 插件用于同源代理鉴权；Android 与普通组合不安装该插件。

## 静态入口与根查询路由

`app/layout.tsx` 与 `app/manifest.ts` 提供静态外壳和 PWA 元数据，`app/page.tsx` 挂载客户端 composition，由 `OrahakoApp` 渲染。插件不新增 Next.js 文件路由；所有页面都以应用根路径的查询参数定位：

```text
/?route=<semantic-route>
/?plugin=<plugin-id>&page=<page-id>
```

用 `ctx.ui.registerPage()` 注册页面和稳定语义 `route`。`ctx.router` 提供 `push`、`replace`、`back`、`href` 与返回守卫，并处理部署 base path（例如 Web 的 `/app/`）。语义目标（含 PWA 快捷方式和原生深链）由通用 `ctx.navigation` 解析；启用教务时，导航也考虑当前 Provider 的能力与 `supportedPlugins`。登录是插件页面，不是独立文件路由。

## PluginContext、生命周期与服务

`definePlugin` 的泛型根据 `inject` 和 `optionalInject` 静态裁剪 `ctx`。`inject` 是必须存在的根服务；`optionalInject` 允许服务缺失，并在服务出现、替换或撤销时重挂消费者，不通过完整 `Context.get` 绕过契约。纯页面型内置插件可通过 `defineLazyPlugin` 声明静态路由与导航元数据，冷启动零加载主体 chunk，在访问目标路由时按需激活并原子替换占位项。`provides` 要求 `apply` 完成后已通过 `ctx.set` 注册服务；`requires` 是插件 ID 到 SemVer 范围的依赖，不能用 `inject` 替代。服务实例归属提供方插件作用域，停用、更新或卸载会释放实例与注册项；消费者因服务替换停止后可在新服务就绪时重启。

注册必须在 `apply` 中完成，并通过 disposer/`ctx.effect` 绑定作用域。不要依赖模块级单例、手搓 `while (pending)` 启动轮询或 `as unknown as` 逃避契约。`Context` 的 `effect`、`on`、`once`、`off`、`emit` 构成生命周期与事件边界。启动对异步 `apply` 使用有界等待；超时或停用后，迟到的 continuation 不得重新发布服务或贡献。内核记录异步 disposer，并在同一插件的下一次启动前等待旧清理完成，避免原生新旧实例交错。

通用服务属于 composition 中的普通运行时插件：

| 服务                          | 包                                 | 责任                                      |
| ----------------------------- | ---------------------------------- | ----------------------------------------- |
| `slots` / `ui` / `appearance` | `runtime/slots`, `runtime/ui`      | Slot、页面、导航、Shell、主题与共享深浅色 |
| `router` / `navigation`       | `runtime/router`                   | 根查询历史、语义目标解析与导航过滤        |
| `i18n` / `settings`           | `runtime/i18n`, `runtime/settings` | 翻译、设置分类                            |
| `storage`                     | `runtime/storage`                  | 本地/安全存储与插件命名空间               |
| `http`                        | `runtime/http`                     | 传输、Cookie 协作、网络活动、中间件管道   |
| `native` / `native-lifecycle` | `runtime/native`                   | 版本化宿主能力、WebView 安全区与深链      |
| `assets` / `plugins`          | `runtime/packages`                 | 包内资源和市场安装                        |

`schedule` 服务向外暴露合并调课补丁、课程覆写、自定义日程与外部源后的统一 `allEntries`、`calendar` 与 `refresh()`；其余教务数据统一由 `provider`、`session` 与 `query` 底座按身份共享缓存提供，不额外为每个业务 UI 插件包装重复的数据服务。定制 Shell 或 `root` 界面插件可以按需消费这些服务自绘核心界面，并在冷门或系统页面回退渲染 `props.children`。

教务运行时是可选服务，按以下边界解耦平台与学校实现：

- **Provider 与扩展**：学校通过 `ctx.providers.registerProvider(schoolId, factory)` 注册；外部或私有插件可通过 `extendProvider` 扩展能力切片，通过 `registerReloginHandler` 注册自定义重登。`SchoolProvider` 以正交 `AcademicSliceMap` 组合认证与业务切片（含用于向校内第三方系统换取票据的 `CasSlice`），`timeZone` 与 `timetable.scheduleRules` 声明学校时区与作息，通用算法不写死学校规则。
- **会话与生命周期隔离**：触发 `AUTH_SESSION_EXPIRED` 且存在可复用凭据时，运行时自动尝试一次无感重登。`reset()` / `logout()` 仅用于用户显式退出；热替换与宿主退出只调用局部 `dispose()`，新实例初始化前等待旧实例释放，旧实例不得清理共享 Query、凭据或 Native 状态。
- **能力门禁与缓存隔离**：Provider 的能力切片与 `supportedPlugins` 共同决定查询、页面与功能插件是否可用。Query record 按身份共享，但各插件的 descriptor、enabled、订阅生命周期及 `query.registerPolicy` 相互隔离。默认组合内置 YSU；初始化向导从市场 `provider` 类别发现更多学校（约定插件 ID `<schoolId>.provider`），选定后作为固定应用身份不再提供运行时切校。

## Slot、UI 与四份派生 Props

`root`（`single`）是唯一预置 Slot。其他 Slot 由插件扩展 `SlotMap` 并在运行时声明；`children` 只授权当前组件渲染所声明的子 Slot。用 `slots.inject` 等待可选 Slot，并在声明撤销时清理贡献。`single` 与 `keyed` 选最低优先级，同一目标同优先级会报错；`list` 与 `chain` 按 `order` 排列。普通贡献仍遵守单声明者原则；替代 Shell 可对已预声明的公共 `shell.*` Slot 使用 `declareChildren: false`，取得渲染授权而不重复声明。

宿主偏好中的 Shell、主题与启动页选择共享同一份 Observable 状态，插件管理器、设置页和 `OrahakoApp` 通过它同步切换。主题 CSS 只由宿主按 `activeTheme` 注入；空值表示默认主题。启动页只保存宿主的 `startupPage`，未设置时回退 `composition.defaults.landing`；Shell 和设置 Store 不维护第二份状态。

页面、Shell、设置和 Slot 组件都用注册点声明 `children`、`store`、`inject`，不得读取 `ctx`、业务 React Context、`useSyncExternalStore` 或直接 `useSWR`。贡献的 `inject` 是无参闭包，只捕获 `apply` 中显式声明的服务，不接收完整 `Context`。语义路由经 `navigation.resolve()`，显式 `?plugin=&page=` 经 `navigation.available()`；两者共享同一能力和 Provider 门禁。唯一 `ui-renderer` 自动派生：

1. **Runtime Share**：owner、作用域类型化 `t`、`locale`。
2. **Child Render Share**：仅当前 `children` 声明授权的 `renderSlot` / `renderSlotChain`。
3. **Store Share**：选择器 `useStore` 与受控 `actions`，不暴露 StoreInstance 或底层 `setState`。
4. **Business Inject Share**：`NoInfer` 锁定的数据/回调；`inject.hooks` 中的 ObservableSource 生成 `use<Name>` 选择器 Hook。

页面和 Slot 有独立错误边界。应用先尝试 `root` 贡献，否则渲染选定或默认 Shell；替代 Shell 失败时由渲染器回退，无法渲染可用界面时显示恢复页。内核可在重复启动崩溃后进入安全模式。

## 作用域 Store 与词典

`defineStore` 是工厂，不创建模块级单例；插件在 `apply` 内以 `store.create(ctx.storage)` 创建实例。持久化键由宿主变为 `orahako-plugin:<plugin-id>:<key>`，插件不得拼接全局存储键或使用全局设置单例。只把 selector 和绑定 action 暴露给组件。

每个插件通过 `defineDictionary({ zh, en })` 持有自己的类型化词典，点路径 Key 在中英文形状间静态检查。词典随插件作用域注册和释放；不维护集中式全局词典。

## HTTP 管道与 Native 边界

`ctx.http.send` 通过平台无关的 `NativeHostBridge`（原生端走各壳的原生 HTTP，如 Android `CapacitorHttp` / HarmonyOS RCP）或同源 Web 代理传输（支持 `GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD` 与 `FormData` 请求体；传入 `transport: "direct"` 时 Web 端跳过 `/api/proxy` 直接调用浏览器 `fetch`，原生端仍走原生 HTTP，用于 CORS 就绪的用户自定义服务器或开放接口），`ctx.http.activity` 提供网络活动快照并支持长任务与插件下载进度上报到顶栏活动条。插件在 `apply` 中用 `ctx.on("http/request", handler)` 和 `ctx.on("http/response", handler)` 注册中间件。HTTP 运行时在传输前后通过 `runHttpRequestPipeline` / `runHttpResponsePipeline` 串行执行中间件管道；处理器返回替换值，或返回 `undefined` 保留当前值。响应处理器还收到实际发送的请求。会话使用教务运行时的 JS CookieJar，不使用 WebView CookieManager 作为会话来源。

主项目（`app/` 与 `packages/*`）完全不依赖 `@capacitor/*`，只面向 `@orahako/sdk` 定义的运行时协议 `globalThis.__ORAHAKO_NATIVE_HOST__`（`NativeHostBridge`）。各原生壳在 WebView 文档启动前自行注入桥接实现（Android 在 `android/bridge/` 打包并由 `MainActivity.load()` 通过 `WebViewCompat.addDocumentStartJavaScript` 注入；HarmonyOS 在 `harmony/bridge/` 打包并由 ArkWeb `javaScriptOnDocumentStart` + `postCall` 注入；Web 端无注入时自动回退内置纯 Web 实现）。`ctx.native.capabilities` 提供 `list`、`has`、`acquire`、`invoke`，其中 `acquire` 返回释放函数；底层原生桥只处理 `describe`、`acquire`、`release`、`invoke` 与 `capabilityEvent`。`android/nativeComposition.gradle` 选择 Android 侧 provider、companion 与 deep-link 配置：app 只依赖 `:native-core` 和所选 provider，通用 `:native-widgets` 可独立于 schedule/exam companion 构建。

ZIP 不能新增原生模块或权限。新增能力需同步 Kotlin 工厂、模块 manifest、`android/app/src/main/assets/native-companion.json`、应用 composition 与插件清单。通用模块通过 `${applicationId}.MainActivity` 和 deep-link 占位符引用宿主身份；允许列表不等于设备支持该能力或用户已授权。

## 外部 ZIP 与 API v1 市场

外部 ZIP 使用 API v1 清单，仅能导入包内相对模块与 [`PLATFORM_MODULES`](packages/core/sdk/src/manifest.ts) 共享的模块实例；动态导入必须是静态字符串或无插值模板字符串，拒绝计算表达式与 glob。包格式、SDK 示例、打包命令（`orahako pack` / `pnpm plugin pack`）与市场发布规范见 [SDK 指南](packages/core/sdk/README.md) 与 [CLI 文档](packages/core/cli/README.md)。社区插件通过 [`orahako-community/plugin-registry`](https://github.com/orahako-community/plugin-registry) 审核收录并校验 SHA-256 分发。

## 安装、恢复与信任

内核校验 ZIP 与清单，从 IndexedDB 加载已安装插件，再解析 Blob ESM 模块图。侧载与每次加载均复核 API 与 `minAppVersion`；市场安装额外校验平台、应用版本、原生能力与 SHA-256。外部访问域名（`hosts`）与用户自定义外部服务器声明（`customHosts`）在安装与详情中透明展示；更新失败时尝试恢复旧包，启动失败保留管理入口，安全模式跳过外部插件并允许原生能力 mismatch 降级为可诊断状态。外部包不得以同 ID 覆盖内置插件（写库前即拒绝），失败回滚不得注销内置运行时。

插件可访问凭据、教务会话、个人数据、网络和 Native API。SHA-256 只证明包与索引字节一致，不证明发布者可信，安装与更新需按同等风险评估。

## 验证门禁

```sh
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run verify-architecture
pnpm run format:check
pnpm run build
pnpm plugin pack <plugin-directory> [output.zip]
npx cap sync
cd android && ./gradlew verifyNativeComposition testDebugUnitTest
```

架构门禁检查包导出、`tsconfig`、导入与组件边界。测试还应覆盖非教务组合启动、根路由与深链、外部功能/替代 Shell ZIP 的安装与停用，以及非 API v1 ZIP 的拒绝行为。

## 跨平台原生能力矩阵

组合中的 `nativeCapabilities` 是启动时校验的必需能力。`optionalNativeCapabilities` 是按平台合并的可选白名单，只有当前原生壳实际声明的条目才会对插件可用；缺少可选项不影响启动。

各平台宿主通过 `NativeHostBridge` 独立声明已注册的能力集合，插件统一通过 `ctx.native.capabilities.has(...)` 与特征探测优雅降级：

| 原生能力 | Android | HarmonyOS NEXT | Web PWA | 说明 |
| --- | :---: | :---: | :---: | --- |
| `native.webview@1` / `native.secure-storage@1` / `native.haptics@1` | ✓ | ✓ | — | 基础壳与安全存储 |
| `native.immersive-material@1` | — | 可选 | — | [沉浸光感](docs/HARMONY_IMMERSIVE_MATERIAL.md)：API 26+ 支持设备的原生控件、菜单和弹层 |
| `native.files@1` | ✓ | ✓ | — | 文本/文件导出（APK 下载/安装仅 Android） |
| `native.ota@1` | ✓ | ✓ | — | Web OTA 热更新（含 SHA-256 校验与回滚） |
| `calendar.sync@1` | ✓ | ✓ | — | 系统日历同步 |
| `notifications.core@1` | ✓ | ✓ | — | 本地通知（电池优化/精确闹钟仅 Android） |
| `reminders.classes@1` | ✓ | ✓ | — | 课前提醒（Android AlarmManager / Live Update；鸿蒙系统代理提醒） |
| `native.geolocation@1` / `native.motion@1` | ✓ | ✓ | — | 定位与加速度/陀螺仪 |
| `widgets.generic@1` / `widgets.schedule@1` / `widgets.exam@1` | ✓ | ✓ | — | Android AppWidget / 鸿蒙 Form Kit 桌面卡片 |
| `native.media-playback@1` | ✓ | ✓ | — | Android MediaSession / 鸿蒙 AVPlayer + AVSession 播控中心与后台音频会话 |
| `background.tasks@1` | ✓ | **Not Planned** | — | 鸿蒙 `WorkScheduler` 受活跃分组 2h–48h 强管控且需引入 NDK JSVM，鸿蒙端仅做前台/手动检查（见 #49） |

