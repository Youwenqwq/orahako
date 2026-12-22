# 发布流程与版本规范

## 版本号

- **Web 版本**（`package.json`）：SemVer，按预发布标识自动映射更新通道（客户端层级包含：`stable < beta < canary`）：
  - `stable`（稳定版）：无预发布后缀，如 `0.16.0`
  - `beta`（预览版）：`-beta.*` / `-rc.*`，如 `0.16.0-beta.1`、`0.16.0-rc.1`
  - `canary`（金丝雀）：推荐使用 `-alpha.*`（如 `0.16.0-alpha.1`），天然满足 SemVer 字典序 `alpha < beta < rc < stable`；不建议在同一版本号内混用 `-canary.*` 与 `-beta.*`（因 SemVer 字典序 `"canary" > "beta"`，若已有 `-canary.*`，同版本切预览版应直接使用 `-rc.*`）
- **APK versionName**（`android/app/build.gradle`）：独立 SemVer，如 `1.6.0`。
- **APK 基础版本码**：`major*1000000 + minor*10000 + patch*100 + stageCode`
  - stable：`99`
  - alpha N：`1..19`
  - beta N：`20 + N`（`21..49`）
  - rc N：`50 + N`（`51..98`）
- **APK versionCode**：基础版本码乘以 `10` 后按产物加 ABI 偏移，保证下一版本的所有产物都高于前一版本的任意 ABI 产物：
  - universal：`base * 10`（旧客户端兼容包）
  - armeabi-v7a：`base * 10 + 1`
  - arm64-v8a：`base * 10 + 2`

## 更新说明模板

```markdown
## 更新说明

### 破坏性变更

- **旧写法 → 新写法**（`minAppVersion: >= v0.x.y`）：说明变更的公共接口或推荐替代能力，方便社区插件按 `minAppVersion` 跟进

### 新功能

- **标题加粗**：描述功能是什么、用户如何使用

### Bug 修复

- **标题加粗**：详细描述问题原因和修复方案

### 改进

- **标题加粗**：描述改动了什么、带来了什么好处

**Full Changelog**: https://github.com/Youwenqwq/orahako/compare/v{PREV}...v{CURR}
```

- 分类顺序固定为：破坏性变更 → 新功能 → Bug 修复 → 改进；没有内容时省略该分类。
- 面向终端用户与 OTA 更新弹窗撰写，语言简洁：功能与改进写清用户可见行为；Bug 修复用通俗语言写清问题因果与修复效果即可，避免堆砌内部函数名、Cookie 名、字段名等实现细节（代码级差异通过 `Full Changelog` 查看；仅在 `破坏性变更` 中点明需要插件作者跟进的公共接口）。
- 末尾保留 `**Full Changelog**` 链接。

## 发布步骤

1. 按需更新独立管理的版本号：Web 版本修改 `package.json`；只有 Android 壳自身发生变化时，才修改 `android/app/build.gradle` 的 `versionName` / `versionCode`；只有鸿蒙原生壳自身发生变化时，才修改 `harmony/AppScope/app.json5` 的 `versionName` / `versionCode`。三方版本互不联动，发布 Web 或 OTA 不要机械递增原生壳版本。无论各方是否有更新，Release Actions 都会按当前 tag 全量构建 Web 与 APK 产物，并自动读取 `harmony/AppScope/app.json5` 的 `versionCode` 同步为 `/api/version` 的 `minHarmonyVersionCode`。
2. 运行 `pnpm run typecheck`。
3. 运行 `./scripts/release.sh`：预检（stable 必须来自 `main`、工作区干净、提交已推送、tag 不存在）→ 创建草稿 → 编辑 notes → 发布。
4. 用 `gh run watch` 等待 `.github/workflows/release.yml` 完成。
5. 用 `gh release view` 确认 `dist.zip`、`app-release-*-universal.apk`、`app-release-*-arm64-v8a.apk` 与 `app-release-*-armeabi-v7a.apk` 已上传，且 `/api/version` 已同步最新通道元数据。
6. **本地构建并补传鸿蒙 HAP**（GitHub Actions 暂不支持自动化构建鸿蒙包）：`release.yml` 完成并同步 `/api/version` 后，在装有 `hvigorw` 的本机执行 `scripts/release-harmony.sh v<version>`，上传 `app-harmony-<version>-unsigned.hap` 至该 Release，并自动触发 `.github/workflows/sync-harmony-hap.yml` 将 HAP 转存至 Cloudflare R2（`orahako-cdn.uwen.me`）且同步 `hapDownloadUrl`、`hapChecksum` 与 `minHarmonyVersionCode` 到 `/api/version`（鸿蒙壳版本有变更时务必执行，常规版本也建议随发版同步补传）。
7. 发布后修改 notes 时，仅重跑原 Release Actions 的 `sync-version` job（`gh run rerun <run-id> --job <job-id>`），不要重跑整个 workflow；草稿阶段的编辑不会触发构建。

## 产物分发与校验

- **不可变归档与镜像**：GitHub Release 始终保存 `dist.zip`、universal APK 与两个 ABI split APK（`arm64-v8a`、`armeabi-v7a`）。若配置了 Cloudflare R2 凭证（`R2_ENDPOINT`、`R2_BUCKET`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`，公开域名由 `vars.DISTRIBUTION_BASE_URL` 控制，默认 `https://orahako-cdn.uwen.me`），`release.yml` 会将产物同步至 `releases/<channel>/<tag>/`，并在元数据切换后按通道保留最近 2 个 tag；未配置时回退至 GitHub Release 下载地址。
- **通道元数据**：EdgeOne `/api/version` 从 `STATS_KV` 按 `stable` / `beta` / `canary` 合成更新清单（写入由 `RELEASE_TOKEN` 鉴权），与 `scripts/deploy-website.sh` 静态部署解耦。为兼容旧版客户端，legacy 字段 `apkVersionCode`、`apkDownloadUrl`、`apkChecksum` 必须始终指向 universal APK。
- **SHA-256 校验**：`release.yml` 在签名完成后自动计算 `webChecksum`、`apkChecksum` 及 `apkVariants["arm64-v8a" | "armeabi-v7a"].checksum` 并写入 `/api/version`（要求 split 版本码偏移分别为 `+2` 与 `+1`），由 CI 统一生成，勿手工拼接。

## HarmonyOS NEXT 测试包分发（本地构建）

- **版本号与升级门控**：鸿蒙壳版本号独立维护于 `harmony/AppScope/app.json5`（`versionCode` / `versionName`，建议按单调递增的整数或 `major*1000000 + minor*10000 + patch*100` 编码），仅在鸿蒙原生壳发生变更时递增；`release.yml` 会自动将该 `versionCode` 同步为 `/api/version` 的 `minHarmonyVersionCode` 与 `releaseUrl`。未改壳时，Web 与插件更新可通过内置的 `native.ota@1` 直接热更新；一旦递增了鸿蒙壳 `versionCode`，旧壳检查更新时会自动拦截 OTA 并引导用户前往对应 GitHub Release 页自签或重新构建安装。
- **构建与上传**：本机装有 DevEco Studio / `hvigorw` 与 `gh` 时，执行：
  ```bash
  scripts/release-harmony.sh           # 仅在本地产出 app-harmony-<version>-unsigned.hap 并打印 SHA-256
  scripts/release-harmony.sh v0.16.0   # 构建并上传至已有 GitHub Release v0.16.0
  ```
  带 tag 上传时，脚本会优先触发 `.github/workflows/sync-harmony-hap.yml`（由 CI 复用 GitHub Secrets 转存至 Cloudflare R2 并 `PATCH /api/version`）；若触发失败则回退为本机直接 `PATCH /api/version`（按"环境变量 `RELEASE_TOKEN` → `website/.env` → `edgeone makers env pull`"自动解析 token）。支持的鸿蒙壳可在应用内下载、打开或保存 HAP。
- **用户侧安装说明**：未上架 AppGallery 阶段发布的产物为未签名包（`*-unsigned.hap`），真机需通过 `Auto-Installer` / `HapSign` 等社区自签工具或 DevEco Studio 自动签名后安装；请勿将本地自动生成的 `harmony/.sign/` 或个人 `signingConfigs` 提交到仓库。
