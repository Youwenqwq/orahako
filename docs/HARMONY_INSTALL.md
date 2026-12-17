# HarmonyOS NEXT 体验与安装指南

> [!NOTE]
> HarmonyOS NEXT 支持目前处于**实验性阶段**，部分原生能力及不同机型/系统版本的兼容性仍在持续完善。如在体验中遇到问题或有改进想法，欢迎提交 [GitHub Issue](https://github.com/Youwenqwq/orahako/issues) 或贡献 [Pull Request](https://github.com/Youwenqwq/orahako/pulls)。

酸橙盒（Orahako）的 HarmonyOS NEXT 原生壳在 GitHub Releases 中提供**未签名安装包**（`app-harmony-<version>-unsigned.hap`），在真机上体验需要通过个人华为开发者账号完成调试签名（自签）后安装。

> [!TIP]
> 酸橙盒鸿蒙版内置了 `native.ota@1` 热更新。**首次签名安装完成后，日常 Web 功能与插件更新均可在应用内直接热更新**，无需每次发版都重新签名安装；仅当原生壳版本升级（应用内会弹出重新安装提醒）或个人调试证书到期时才需要重签。

## 前置准备

1. **设备要求**：HarmonyOS NEXT 5.0（API 12）及以上真机。
2. **开启开发者模式与调试**：
   - 打开手机 **设置 → 关于手机**，连续点击 **版本号** 直至提示已进入开发者模式。
   - 返回 **设置 → 系统 → 开发者选项**，开启 **USB 调试** 和/或 **无线调试**。
3. **华为开发者账号**：准备一个已完成实名认证的华为开发者账号（用于申请个人调试证书与 Profile）。

---

## 方式一：使用社区自签工具安装（推荐）

> [!WARNING]
> 本节提及的社区自签工具均由第三方独立开发维护，与酸橙盒项目无从属关系。由于自签流程需要登录你的华为开发者账号以申请临时调试证书，**本项目不对任何第三方自签工具的安全性、可用性或由此产生的账号与设备风险负责**。请自行评估风险并仅从工具官方 GitHub Release 获取；如有顾虑，请直接使用下方“方式二”通过官方 DevEco Studio 从源码本地签名安装。

无需安装体积庞大的 DevEco Studio，直接下载 Release 产出的未签名 `.hap` 即可完成自签与安装。

### 使用电脑或另一台 Android 设备

1. 前往 [GitHub Releases](https://github.com/Youwenqwq/orahako/releases) 下载最新版本的 `app-harmony-<version>-unsigned.hap`。
2. 任选一款开源自签安装工具（请务必仅从工具的官方 GitHub Release 获取）：
   - **[Auto-Installer（小白调试助手）](https://github.com/likuai2010/auto-installer)**：跨平台支持 **Windows / macOS / Linux / Android**。如果没有电脑，也可以在另一台 Android 手机上安装后，与鸿蒙手机连入同一 Wi-Fi，通过无线调试远程完成签名与安装。
   - **[HapSign](https://github.com/guantw/HapSign)**：开源的 HAP 自动调试签名与 `hdc` 安装工具（支持桌面 GUI 与命令行）。
3. **连接设备**：
   - **无线调试**：在鸿蒙手机的“无线调试”页面查看 IP 与端口，确保控制端与鸿蒙手机处于同一局域网后输入连接，并在手机弹窗中点击“允许”。
   - **USB 调试**：使用数据线连接电脑并在手机端允许调试。
4. **登录并安装**：
   - 在工具内登录你的华为开发者账号，工具会自动为当前设备申请调试 Profile。
   - 导入下载好的 `app-harmony-<version>-unsigned.hap`，点击签名并安装即可。

### 使用鸿蒙设备本机安装

如果希望直接在鸿蒙设备上签名安装，可以使用支持本机无线调试的社区工具，例如 [HAP调测安装器](https://github.com/houzijun3/hap-debug-installer)。请先核对工具支持的系统版本。若工具本身也以未签名 HAP 发布，首次需借助电脑或另一台 Android 设备，按上节步骤为**工具本身**签名并安装。

1. 在鸿蒙设备上开启**无线调试**，在工具中登录华为开发者账号，按提示完成账号授权和签名配置。系统弹出调试授权提示时，确认请求来自本机后允许连接；如果未能自动连接，可按工具提示填写无线调试页面显示的端口。
2. 在本机从 [GitHub Releases](https://github.com/Youwenqwq/orahako/releases) 下载酸橙盒的 `app-harmony-<version>-unsigned.hap`，在工具内选择该文件。
3. 核对应用包名（`me.uwen.orahako`）、版本和权限，确认后签名并安装。妥善保留未签名原包和签名配置，供续签或更新时使用。

### 为当前版本续签

调试签名的有效期以工具显示的到期日为准。**续签不需要下载新版酸橙盒**。到期前打开原签名工具，确认账号和调试连接可用，在酸橙盒的安装记录中选择手动续签。若工具没有续签入口，可使用原签名身份为当前版本的未签名 HAP 重新签名，尝试覆盖安装。

部分工具支持保留原包并自动续签。后台任务可能受系统限制，开启后仍请在到期前主动打开工具，检查续签结果和新的有效期。

---

## 方式二：使用 DevEco Studio 从源码构建（适合开发者）

如果你希望自行修改原生壳代码或直接在 IDE 中真机调试，可以从源码构建：

1. 安装 [Node.js](https://nodejs.org/)、`pnpm` 以及 [DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/)。
2. 在仓库根目录构建前端并同步鸿蒙桥接与资源：
   ```sh
   pnpm install
   pnpm run build
   pnpm run sync:harmony
   ```
3. 用 DevEco Studio 打开仓库内的 `harmony/` 目录。
4. 通过 USB 或无线调试连接真机，在 **File → Project Structure → Signing Configs** 中登录华为账号并勾选 **Automatically generate signature**。
5. 点击运行即可自动签名并安装到真机；如需仅导出未签名包，可在 `harmony/` 目录执行 `hvigorw assembleHap --no-daemon`。

> [!NOTE]
> 请勿将本地自动生成的 `harmony/.sign/` 目录或个人 `signingConfigs` 提交到 Git 仓库。

---

## 常见问题

- **安装时提示签名/包名冲突**：先保留已安装的应用，核对包名并尝试使用原工具和原签名密钥覆盖安装。即使登录同一个华为账号，更换工具后生成的密钥也可能不同。卸载会清除应用本地数据，确需卸载时请先备份。
- **调试签名已过期，应用无法打开**：优先按上文“为当前版本续签”的步骤恢复，无需先卸载。若本机签名工具也已过期，可借助电脑或另一台 Android 设备，用原签名配置恢复该工具，再为酸橙盒续签。
- **应用内提示“需重新安装”**：这次更新需要升级原生壳。请沿用原签名身份安装新版，或拉取最新源码重新构建。
  - 如果看到“下载安装包”，点击后等待下载和校验完成。选择“使用其他应用打开”，在系统选择器中选用支持 `.hap` 的签名工具；也可选择“另存为安装包”，再将文件导入自签工具。
  - 若原生壳较旧或更新清单缺少 HAP 下载地址或校验信息，可通过“前往发布页”或 [GitHub Releases](https://github.com/Youwenqwq/orahako/releases) 下载新版未签名 HAP，再按上文步骤签名安装。
- **参与改进与排障**：如计划参与鸿蒙原生壳调试或贡献 PR，可先阅读 [鸿蒙适配碎碎念与踩坑记录](HARMONY_NOTES.md) 了解已知的系统与 ArkWeb 差异。
