import AppKit
import Carbon.HIToolbox

@MainActor
final class StatusBarController: NSObject {
    static let shared = StatusBarController()

    private struct ScheduledClass: Codable {
        let name: String
        let classroom: String
        let startsAt: Date
        let endsAt: Date
    }

    private let defaultsKey = "OrahakoStatusBarClasses"
    private let clock: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return formatter
    }()
    private var classes: [ScheduledClass] = []
    private var item: NSStatusItem?
    private var trackingMenu: NSMenu?
    private var hotKey: GlobalHotKey?
    private var shortcutHint: String?
    private var timer: Timer?
    private var openApp: (() -> Void)?
    private var openSettings: (() -> Void)?

    func install(openApp: @escaping () -> Void, openSettings: @escaping () -> Void) {
        self.openApp = openApp
        self.openSettings = openSettings
        if let data = UserDefaults.standard.data(forKey: defaultsKey),
           let cached = try? JSONDecoder().decode([ScheduledClass].self, from: data) {
            classes = cached
        }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.autosaveName = "OrahakoStatusItem"
        item.button?.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        item.button?.target = self
        item.button?.action = #selector(toggleMenu)
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        self.item = item

        let activate: () -> Void = { [weak self] in
            MainActor.assumeIsolated { self?.toggleMenu() }
        }
        let keyCode = UInt32(kVK_ANSI_Y)
        if let preferred = GlobalHotKey(keyCode: keyCode, modifiers: UInt32(cmdKey | optionKey), action: activate) {
            hotKey = preferred
            shortcutHint = "⌥⌘Y"
        } else if let alternate = GlobalHotKey(keyCode: keyCode, modifiers: UInt32(controlKey | cmdKey | optionKey), action: activate) {
            hotKey = alternate
            shortcutHint = "⌃⌥⌘Y"
        }
        let timer = Timer(timeInterval: 30, target: self, selector: #selector(tick(_:)), userInfo: nil, repeats: true)
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        refresh()
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        hotKey = nil
        trackingMenu?.cancelTracking()
        if let item { NSStatusBar.system.removeStatusItem(item) }
        item = nil
    }

    func setClasses(_ payload: [String: Any]) throws -> [String: Any] {
        guard let rows = payload["classes"] as? [[String: Any]], rows.count <= 100 else {
            throw BridgeFailure("INVALID_ARGUMENT", "The agenda requires a list of at most 100 classes.")
        }
        let sorted = try rows.map { row -> ScheduledClass in
            guard let name = row["name"] as? String, !name.isEmpty,
                  let classroom = row["classroom"] as? String,
                  let start = bridgeDate(row["startsAt"]), let end = bridgeDate(row["endsAt"]), end > start else {
                throw BridgeFailure("INVALID_ARGUMENT", "Invalid agenda class.")
            }
            return ScheduledClass(name: String(name.prefix(200)), classroom: String(classroom.prefix(200)),
                                  startsAt: start, endsAt: end)
        }.sorted { $0.startsAt < $1.startsAt }
        let data = try JSONEncoder().encode(sorted)
        UserDefaults.standard.set(data, forKey: defaultsKey)
        classes = sorted
        refresh()
        return ["updated": sorted.count]
    }

    func clear() {
        classes = []
        UserDefaults.standard.removeObject(forKey: defaultsKey)
        refresh()
    }

    @objc private func tick(_ timer: Timer) { refresh() }

    private func refresh() {
        guard let button = item?.button else { return }
        let now = Date()
        let current = classes.first { $0.startsAt <= now && $0.endsAt > now }
        let next = classes.first { $0.startsAt > now }
        if let current {
            button.title = "上课中 \(shortName(current.name))"
        } else if let next {
            button.title = "下节 \(clock.string(from: next.startsAt)) \(shortName(next.name))"
        } else {
            button.title = "酸橙盒"
        }
        button.toolTip = shortcutHint.map { "课程安排 · \($0)" } ?? "课程安排"
    }

    private func shortName(_ name: String) -> String {
        name.count > 8 ? String(name.prefix(8)) + "…" : name
    }

    @objc private func toggleMenu() {
        if let trackingMenu {
            trackingMenu.cancelTracking()
            return
        }
        guard let button = item?.button else { return }
        refresh()
        let menu = NSMenu(title: "课程安排")
        menu.autoenablesItems = false
        let now = Date()
        let calendar = Calendar.autoupdatingCurrent
        let today = classes.filter { calendar.isDate($0.startsAt, inSameDayAs: now) }
        let tomorrow = classes.filter { calendar.isDateInTomorrow($0.startsAt) }
        appendAgenda("今天", classes: today, to: menu)
        menu.addItem(.separator())
        appendAgenda("明天", classes: tomorrow, to: menu)
        if let next = classes.first(where: { $0.startsAt > now }),
           !calendar.isDateInToday(next.startsAt), !calendar.isDateInTomorrow(next.startsAt) {
            menu.addItem(.separator())
            let row = menu.addItem(withTitle: "下次 · \(next.startsAt.formatted(date: .abbreviated, time: .omitted))  \(description(of: next))",
                                   action: nil, keyEquivalent: "")
            row.isEnabled = false
        }
        menu.addItem(.separator())
        menu.addItem(withTitle: "打开酸橙盒", action: #selector(showApp), keyEquivalent: "").target = self
        menu.addItem(withTitle: "设置…", action: #selector(showSettings), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出酸橙盒", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "").target = NSApp

        // Native menu tracking dismisses on an outside click or Escape.
        trackingMenu = menu
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.minY - 2), in: button)
        trackingMenu = nil
    }

    private func appendAgenda(_ title: String, classes: [ScheduledClass], to menu: NSMenu) {
        menu.addItem(NSMenuItem.sectionHeader(title: title))
        if classes.isEmpty {
            let row = menu.addItem(withTitle: "没有课程安排", action: nil, keyEquivalent: "")
            row.isEnabled = false
        }
        for entry in classes {
            let row = menu.addItem(withTitle: description(of: entry), action: nil, keyEquivalent: "")
            row.isEnabled = false
        }
    }

    private func description(of entry: ScheduledClass) -> String {
        let start = clock.string(from: entry.startsAt)
        let end = clock.string(from: entry.endsAt)
        let room = entry.classroom.isEmpty ? "" : " · \(entry.classroom)"
        return "\(start)–\(end)  \(entry.name)\(room)"
    }

    @objc private func showApp() { openApp?() }
    @objc private func showSettings() { openSettings?() }
}
