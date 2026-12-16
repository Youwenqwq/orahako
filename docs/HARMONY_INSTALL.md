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

如果手机上已有 HAP调测安装器，可直接跳到[在鸿蒙手机上安装和续签](#在鸿蒙手机上安装和续签)。也可以用电脑或另一台 Android 设备完成安装。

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

### 在鸿蒙手机上安装和续签

[HAP调测安装器](https://github.com/houzijun3/hap-debug-installer) 通过本机无线调试安装应用。以下以安装器 **0.1.6** 为例，需要 **HarmonyOS 6.1.1（API 24）及以上**。

**首次安装工具**时，从[安装器发布页](https://github.com/houzijun3/hap-debug-installer/releases/latest) 下载 `hap-debug-installer-<版本>-unsigned.hap`。这个文件本身也需要签名。请先按上方步骤用电脑或另一台 Android 设备签名安装这个文件，之后就能在鸿蒙手机上完成以下操作。

1. **准备签名**。打开安装器，按向导登录华为开发者账号。开启本机无线调试，在「准备签名」页点「开始准备」，按系统提示授权。若连接失败，填写手机无线调试页面显示的端口后重试。
2. **选择是否自动续期**。若希望安装器保留酸橙盒原包并在到期前尝试续签，在向导中点「启用自动续期」。安装后可在「管理」中单独关闭。
3. **安装酸橙盒**。在手机上从[酸橙盒发布页](https://github.com/Youwenqwq/orahako/releases) 下载 `app-harmony-<version>-unsigned.hap`。在安装器的「本地 → 选择安装包」中选中该文件，或在文件管理器中打开它并选择「HAP调测安装器」。等待签名和验签完成，看到「检查通过」后核对应用名称，点「继续安装」。安装完成后点「打开」。

**更新原生壳**时，用同一签名身份打开新版酸橙盒 HAP，检查通过后点「更新」。安装器只接受内部版本编号（`versionCode`）更高的新包。日常 Web 热更新仍在酸橙盒内完成。

**为当前版本续签**时，若已保留原包，在安装器中打开「管理 → 酸橙盒 → 立即续签」。启用自动续期后，请在授权到期前 7 天内打开安装器，保持无线调试可用，并在「管理」中核对新的到期日。安装器未运行时不会定时唤醒。详见[安装器使用与恢复说明](https://github.com/houzijun3/hap-debug-installer/blob/v0.1.6/USAGE.md)。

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

- **安装时提示签名/包名冲突**：若已安装酸橙盒（`me.uwen.orahako`），请优先使用原签名工具和原密钥更新。换用工具时，即使登录同一华为账号，签名身份也可能不同。卸载会清除应用本地数据，请先备份需要保留的数据。
- **调试签名有效期**：个人开发者账号生成的调试签名通常有有效期限制（视账号类型与工具而定，常见为 14 天或 180 天），到期后应用无法打开时重新连接工具续签覆盖安装即可，本地数据通常可保留。
- **应用内提示“发现新版本（需重新安装）”**：说明新版 Web 依赖更新的鸿蒙原生壳。支持应用内下载的版本可选择「另存为 HAP」。如果已检测到 HAP调测安装器（界面中称为「HAP 调测助手」），还可以选择「下载并安装」，在安装器中确认。普通检查不会下载当前内置版本。缺少 HAP 下载接口的官方旧壳仍可通过「前往发布页」获取安装包。
- **授权检测助手**：仅鸿蒙版提供「允许检测 HAP 调测助手」开关，默认关闭。可在首次向导的权限页、「我的 → 设置」或「Debug → 模块面板 → 鸿蒙安装调试」开启。系统自动管理应用查询权限 `GET_BUNDLE_INFO`，开关只控制本应用是否查询指定助手。若系统拒绝跨应用查询（`getBundleInfo: 201`），会用 `canOpenLink` 检测配套助手声明的 `hapdebuginstaller://fileopen`。专用链接仅用来检测，不会被打开，也不会接收文件。旧助手若未声明此链接且包查询受限，只能另存 HAP。
- **测试安装流程**：在鸿蒙版的「Debug → 模块面板」顶部，点击「鸿蒙安装调试」中的「下载并测试安装」会取回当前内置版本的官方未签名包。按钮始终显示，只有检测到可用的 HAP 调测助手才会通过它声明的文件打开方式交付 `.hap`，否则进入另存流程。系统仅在 `io.github.houzijun3.hapdebuginstaller` 包内匹配 `viewData` 和 `openharmony.hap`。若打开被拒绝，可查看系统错误码，选择「另存为 HAP」复用已校验的文件。没有匹配的发布文件或校验失败时会停止。使用 HAP调测安装器 0.1.6 时，若测试包与已安装版本的内部编号相同，安装器会提示「已安装相同版本的应用」。这表示文件已送达安装器，测试到此即可取消。
- **参与改进与排障**：如计划参与鸿蒙原生壳调试或贡献 PR，可先阅读 [鸿蒙适配碎碎念与踩坑记录](HARMONY_NOTES.md) 了解已知的系统与 ArkWeb 差异。
