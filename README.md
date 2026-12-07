<div align="center">
  <img src="public/icon.svg" alt="Orahako" width="88" height="88" />
  <h1>酸橙盒 Orahako</h1>
  <p>面向大学通用线上服务的第三方客户端，构建于可替换微内核插件架构之上</p>
  <p>
    <a href="PLUGIN_ARCHITECTURE.md">插件组合架构</a> ·
    <a href="docs/UI_GUIDELINES.md">UI 规范</a> ·
    <a href="packages/core/sdk/README.md">API v1 SDK</a> ·
    <a href="packages/core/cli/README.md">插件 CLI</a> ·
    <a href="https://github.com/Youwenqwq/orahako/releases">下载 APK</a>
  </p>
</div>

> [!NOTE]
> 本项目处于 **0.x 开发者预览阶段**。API v1、清单格式、Slot、Provider 与运行时行为可能发生不兼容变更；插件作者应约束 `apiVersion` 与 `minAppVersion`。

内核只负责组合、ZIP / 插件作用域生命周期、恢复和通用 Native bridge；通用应用服务、可选教务运行时、燕大 Provider 与默认界面都由可替换插件提供。

## 架构速览

API v1 将通用契约与内核、运行时服务、教务能力、客户端 UI、业务插件和应用组合分别放在 `packages/{core,runtime,edu,client,plugins,bundle}`，所有运行时页面通过 `ctx.router` 以根路径查询参数定位（如 `/?route=schedule`）。

默认应用按 `platform → academic → ysu` 叠加三个 Bundle：非教务应用只需平台 Bundle，不依赖 Provider、会话或教务查询；燕大组合在教务 Bundle 之上加入燕大 Provider 与应用配置。更多边界与生命周期约束见 [插件组合架构](PLUGIN_ARCHITECTURE.md)。

## 功能与安装

默认组合提供成绩与 GPA、日程、考试与补考、学生信息、培养方案、评教、校园服务、通知、桌面小组件和扩展 Shell；具体可用功能由当前 Provider 的能力切片与 `supportedPlugins` 决定。

- **获取应用**：从 [GitHub Releases](https://github.com/Youwenqwq/orahako/releases) 下载最新签名 APK；Web 端为同一代码库导出的静态 PWA，原生端通过 Capacitor 打包并支持 OTA 热更新。
- **插件与市场**：应用内市场由社区仓库 [`orahako-community/plugin-registry`](https://github.com/orahako-community/plugin-registry) 维护（插件作者可通过 Pull Request 提交声明式收录），安装包下载后强制校验 SHA-256。应用内插件管理器也支持从本地安装可信来源的 ZIP 包。
- **安全边界**：插件与宿主共享 JS 运行环境，可访问凭据、会话、网络与 Native 能力，请只安装可信来源。

### 数据与兼容性

原生端直接访问学校系统；Web 端经同源 EdgeOne 边缘函数按域名白名单转发。内置插件不提供集中存储教务数据的业务后端。Android 的教务凭据使用系统安全存储；Web 没有同等安全存储保证。

Android 要求 8.0（API 26）及以上，系统 WebView 至少为 Chromium 111；Web 端要求 Chromium 内核高于 119。

macOS 本地构建要求 Apple Silicon、macOS 14.4+ 和已安装的固定代码签名身份；不提供 APK/OTA 更新。
macOS 教务凭据保存在本机加密文件中，密钥由系统钥匙串保护。启动时只尝试静默读取；若需要授权，从「酸橙盒 → 解锁本机凭据…」手动解锁。
可从菜单栏查看今明日程，或用 `⌥⌘Y` 打开（被其他应用占用时用 `⌃⌥⌘Y`）；系统上课提醒须单独授予通知权限。

## 开发与验证

```sh
pnpm install
pnpm run dev
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run verify-architecture
pnpm run format:check
pnpm run build
pnpm run build:packages
pnpm plugin pack <plugin-directory> [output.zip]
```

macOS 本地打包：`pnpm run build:macos`，产物为 `macos/build/酸橙盒.app`。默认使用 `YSU Client Local Signing`，可通过 `MACOS_CODESIGN_IDENTITY` 指定已安装的签名身份，通过 `MACOS_APP_OUTPUT_DIR` 指定独立输出目录。

外部包的 API v1 清单、共享模块 `PLATFORM_MODULES`、独立仓库使用 `@orahako/sdk` 与 `@orahako/cli` 打包及发布流程见 [SDK 指南](packages/core/sdk/README.md) 与 [CLI 文档](packages/core/cli/README.md)。公共 npm 包（`@orahako/sdk`、`@orahako/ui-primitives`、`@orahako/academic-sdk`、`@orahako/cli`）由 `pnpm run build:packages` 构建，并通过 `pnpm run publish:packages` 发布。

Android 组合验证：

```sh
pnpm run build
npx cap sync
cd android && ./gradlew verifyNativeComposition testDebugUnitTest
```

发布入口（详细流程与校验规范见 [发布指南](docs/RELEASE.md)）：

```sh
pnpm run release
```

## 相关项目与协议

- [orahako-community/plugin-registry](https://github.com/orahako-community/plugin-registry) — 社区插件市场索引与 ZIP 分发仓库

本项目源代码按 [GPL-3.0 协议](LICENSE) 开放。
