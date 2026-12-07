import AppKit
import UniformTypeIdentifiers
import WebKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var webView: WKWebView?
    private var window: NSWindow?
    private var server: StaticAssetServer?
    private var bridge: NativeBridge?
    private var terminating = false
    private var assetsReady = false
    private var initialURL = AppOrigin.url
    private var loggedPageLoad = false
    private let notifications = NotifyBridge()
    private var presentedKeychainWarning = false
    private var unlockStorageItem: NSMenuItem?
    private var storageLocked = false
    private var unlockingStorage = false

    func applicationWillFinishLaunching(_ notification: Notification) {
        notifications.onOpen = { [weak self] route in
            self?.showWindow()
            if let route { self?.navigate(to: AppOrigin.route(route)) }
        }
        notifications.install()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.regular)
        installMenus()
        do {
            guard let resources = Bundle.main.resourceURL else { throw LaunchError.missingResources }
            let server = try StaticAssetServer(root: resources.appendingPathComponent("Web", isDirectory: true))
            let bridge = try NativeBridge(allowlistURL: resources.appendingPathComponent("native-allowed-hosts.json"),
                                          notifications: notifications)
            self.server = server
            self.bridge = bridge
            createWindow(bridge: bridge)
            StatusBarController.shared.install(
                openApp: { [weak self] in self?.showWindow() },
                openSettings: { [weak self] in self?.openSettings(nil) }
            )
            bridge.onKeychainFailure = { [weak self] failure in self?.showKeychainWarning(failure) }
            try server.start(onReady: { [weak self] in
                guard let self, !self.terminating else { return }
                // Never load an existing server at this address.
                self.assetsReady = true
                NSLog("Orahako: static assets ready on %@", AppOrigin.authority)
                self.navigate(to: self.initialURL)
            }, onFailure: { [weak self] in
                self?.fail("无法启动本地资源服务", detail: "端口 \(AppOrigin.port) 可能已被占用。请关闭其他酸橙盒实例后重试；应用不会连接已有的未知服务。")
            })
        } catch {
            fail("无法启动酸橙盒", detail: "应用资源或网络配置不完整。请重新安装完整的应用后再试。")
        }
    }

    private func createWindow(bridge: NativeBridge) {
        let controller = WKUserContentController()
        controller.addScriptMessageHandler(bridge, contentWorld: .page, name: NativeBridge.handlerName)
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = controller
        configuration.websiteDataStore = .default()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isInspectable = ProcessInfo.processInfo.environment["MACOS_WEB_INSPECT"] == "1"
        bridge.webView = webView
        self.webView = webView

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 800),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "酸橙盒"
        window.minSize = NSSize(width: 760, height: 560)
        window.isReleasedWhenClosed = false
        window.contentView = webView

        window.center()
        _ = window.setFrameUsingName("OrahakoMainWindow")
        window.setFrameAutosaveName("OrahakoMainWindow")
        self.window = window
        showWindow()
    }

    /// The menu-bar item stays useful after the window closes; Quit is explicit.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        shutdown()
        return .terminateNow
    }

    func applicationWillTerminate(_ notification: Notification) {
        shutdown()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        guard !terminating else { return false }
        showWindow()
        return true
    }

    private func showWindow() {
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func navigate(to url: URL) {
        guard !terminating else { return }
        if assetsReady {
            if webView?.url != url { webView?.load(URLRequest(url: url)) }
        } else {
            initialURL = url
        }
    }

    @objc private func openSettings(_ sender: Any?) {
        showWindow()
        navigate(to: AppOrigin.route("settings"))
    }

    private func showKeychainWarning(_ failure: BridgeFailure) {
        if failure.code == SecureStore.unlockRequiredCode {
            guard !storageLocked else { return }
            storageLocked = true
            unlockStorageItem?.isHidden = false
            window?.subtitle = "本机凭据未解锁 · 在「酸橙盒」菜单中恢复登录状态"
            return
        }
        guard !presentedKeychainWarning, let window else { return }
        presentedKeychainWarning = true
        showWindow()
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "无法访问本机凭据"
        alert.informativeText = failure.message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    @objc private func unlockLocalCredentials(_ sender: Any?) {
        guard storageLocked, !unlockingStorage, let bridge else { return }
        unlockingStorage = true
        showWindow()
        window?.subtitle = "正在解锁本机凭据…"
        Task { @MainActor in
            defer { unlockingStorage = false }
            do {
                try await bridge.unlockSecureStorage()
                guard !terminating else { return }
                storageLocked = false
                unlockStorageItem?.isHidden = true
                window?.subtitle = ""
                // Rehydrate the saved session instead of keeping the signed-out snapshot.
                webView?.load(URLRequest(url: AppOrigin.url))
            } catch let failure as BridgeFailure {
                guard !terminating else { return }
                window?.subtitle = "本机凭据未解锁 · 可在「酸橙盒」菜单中重试"
                showKeychainWarning(failure)
            } catch {
                guard !terminating else { return }
                window?.subtitle = "本机凭据未解锁 · 可在「酸橙盒」菜单中重试"
            }
        }
    }

    private func shutdown() {
        guard !terminating else { return }
        terminating = true
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: NativeBridge.handlerName, contentWorld: .page)
        // Pending notifications belong to the OS; quitting must not cancel them.
        StatusBarController.shared.stop()
        bridge?.stop()
        bridge = nil
        server?.stop()
        server = nil
        webView = nil
        window?.contentView = nil
        window = nil
    }

    private func fail(_ title: String, detail: String) {
        guard !terminating else { return }
        shutdown()
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = title
        alert.informativeText = detail
        alert.addButton(withTitle: "退出")
        alert.runModal()
        NSApplication.shared.terminate(nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if AppOrigin.contains(url) {
            decisionHandler(.allow)
            return
        }
        // Script-created windows require a user gesture because automatic window opening is disabled.
        let sourceIsTrusted = navigationAction.sourceFrame.isMainFrame
            && AppOrigin.contains(navigationAction.sourceFrame.request.url)
        if sourceIsTrusted, navigationAction.navigationType == .linkActivated || navigationAction.targetFrame == nil,
           let url, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(AppOrigin.contains(navigationResponse.response.url) && navigationResponse.canShowMIMEType ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if AppOrigin.contains(navigationAction.request.url) {
            webView.load(navigationAction.request)
        }
        return nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !loggedPageLoad, AppOrigin.contains(webView.url) else { return }
        loggedPageLoad = true
        NSLog("Orahako: bundled WebKit page loaded")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        guard nsError.code != NSURLErrorCancelled,
              !(nsError.domain == "WebKitErrorDomain" && nsError.code == 102) else { return }
        fail("无法载入应用界面", detail: "内置资源无法从本地资源服务载入。请退出后重新打开完整的应用。")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard !terminating else { return }
        fail("应用页面进程已停止", detail: "请退出后重新打开酸橙盒。")
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        guard frame.isMainFrame, AppOrigin.contains(frame.request.url), let window else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.image, .zip]
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard frame.isMainFrame, AppOrigin.contains(frame.request.url) else { completionHandler(); return }
        let alert = NSAlert()
        alert.messageText = "酸橙盒"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        if let window {
            alert.beginSheetModal(for: window) { _ in completionHandler() }
        } else {
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, AppOrigin.contains(frame.request.url), let window else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = "燕大终端"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { response in completionHandler(response == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        guard frame.isMainFrame, AppOrigin.contains(frame.request.url), let window else { completionHandler(nil); return }
        let alert = NSAlert()
        alert.messageText = "燕大终端"
        alert.informativeText = prompt
        let field = NSTextField(string: defaultText ?? "")
        field.frame = NSRect(x: 0, y: 0, width: 320, height: 24)
        alert.accessoryView = field
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { response in
            completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
        }
    }

    private func installMenus() {
        let main = NSMenu()
        let app = NSMenu(title: "酸橙盒")
        app.addItem(withTitle: "关于酸橙盒", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        let settings = app.addItem(withTitle: "设置…", action: #selector(openSettings(_:)), keyEquivalent: ",")
        settings.target = self
        let unlock = app.addItem(withTitle: "解锁本机凭据…", action: #selector(unlockLocalCredentials(_:)), keyEquivalent: "")
        unlock.target = self
        unlock.isHidden = true
        unlockStorageItem = unlock
        app.addItem(.separator())
        let services = NSMenu(title: "服务")
        let servicesItem = app.addItem(withTitle: "服务", action: nil, keyEquivalent: "")
        servicesItem.submenu = services
        NSApplication.shared.servicesMenu = services
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏酸橙盒", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = app.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        app.addItem(withTitle: "显示全部", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "退出酸橙盒", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        addMenu(app, to: main)

        let file = NSMenu(title: "文件")
        file.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        addMenu(file, to: main)

        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        addMenu(edit, to: main)

        let view = NSMenu(title: "显示")
        let reload = view.addItem(withTitle: "重新载入", action: #selector(reloadPage(_:)), keyEquivalent: "r")
        reload.target = self
        let back = view.addItem(withTitle: "后退", action: #selector(goBack(_:)), keyEquivalent: "[")
        back.target = self
        let forward = view.addItem(withTitle: "前进", action: #selector(goForward(_:)), keyEquivalent: "]")
        forward.target = self
        view.addItem(.separator())
        let fullscreen = view.addItem(withTitle: "进入全屏幕", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullscreen.keyEquivalentModifierMask = [.command, .control]
        addMenu(view, to: main)

        let windows = NSMenu(title: "窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(.separator())
        windows.addItem(withTitle: "前置全部窗口", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")
        addMenu(windows, to: main)
        NSApplication.shared.windowsMenu = windows
        NSApplication.shared.mainMenu = main
    }

    private func addMenu(_ menu: NSMenu, to main: NSMenu) {
        let item = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
        item.submenu = menu
        main.addItem(item)
    }

    @objc private func reloadPage(_ sender: Any?) { webView?.reload() }
    @objc private func goBack(_ sender: Any?) { if webView?.canGoBack == true { webView?.goBack() } }
    @objc private func goForward(_ sender: Any?) { if webView?.canGoForward == true { webView?.goForward() } }

    private enum LaunchError: Error { case missingResources }
}
