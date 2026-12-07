import AppKit
import CryptoKit
import UserNotifications

@MainActor
final class NotifyBridge: NSObject, UNUserNotificationCenterDelegate {
    var onOpen: ((String?) -> Void)?
    private let center = UNUserNotificationCenter.current()
    private let classPrefix = "class-alarm:"
    private let postPrefix = "local-notification:"
    private var nextPostID = 50_000
    private var mutationTail: Task<Void, Never>?

    func install() { center.delegate = self }

    func perform(_ id: String, _ method: String, payload: [String: Any]) async throws -> [String: Any] {
        switch (id, method) {
        case ("notifications.core", "checkPermissions"):
            return await permission()
        case ("notifications.core", "requestPermissions"):
            do {
                _ = try await center.requestAuthorization(options: [.alert, .sound])
                return await permission()
            } catch {
                throw BridgeFailure("CAPABILITY_ERROR", "Unable to request notification permission in macOS.")
            }
        case ("notifications.core", "openNotificationSettings"):
            let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!
            return ["opened": NSWorkspace.shared.open(url)]
        default:
            // Logical notification mutations are serialized through their asynchronous
            // completion, so cancel cannot race or leave newly added requests behind.
            let previous = mutationTail
            let operation = Task { @MainActor in
                await previous?.value
                switch (id, method) {
                case ("reminders.classes", "schedule"): return try await self.schedule(payload)
                case ("reminders.classes", "cancel"): return try await self.cancelClasses(payload)
                case ("notifications.core", "post"): return try await self.post(payload)
                case ("notifications.core", "cancel"): return try await self.cancelPost(payload)
                case ("notifications.core", "cancelAll"):
                    _ = await self.removeNotifications { $0.identifier.hasPrefix(self.postPrefix) }
                    return ["cancelled": true]
                default: throw BridgeFailure("UNKNOWN_METHOD", "Unknown notification method.")
                }
            }
            mutationTail = Task { _ = await operation.result }
            return try await operation.value
        }
    }

    private func permission() async -> [String: Any] {
        let status = await center.notificationSettings().authorizationStatus
        switch status {
        case .authorized: return ["granted": true, "status": "authorized"]
        case .provisional: return ["granted": true, "status": "provisional"]
        case .denied: return ["granted": false, "status": "denied"]
        case .notDetermined: return ["granted": false, "status": "notDetermined"]
        @unknown default: return ["granted": false, "status": "unknown"]
        }
    }

    private func requirePermission() async throws {
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional else {
            throw BridgeFailure("CAPABILITY_ERROR", "Allow 酸橙盒 notifications in System Settings first.")
        }
    }

    private struct ClassAlarm {
        let id: String
        let title: String
        let body: String
        let fire: Date
        let start: Date
    }

    private func schedule(_ payload: [String: Any]) async throws -> [String: Any] {
        guard let rows = payload["alarms"] as? [[String: Any]], rows.count <= 500 else {
            throw BridgeFailure("INVALID_ARGUMENT", "Class reminders require a list of at most 500 alarms.")
        }
        let namespace = try optionalString(payload, "namespace", limit: 128)
        let prefix = classPrefix + digest(namespace ?? "") + ":"
        var seen = Set<String>()
        var alarms: [ClassAlarm] = []
        for row in rows {
            guard let key = row["alarmId"] as? String, !key.isEmpty, key.utf8.count <= 512,
                  let title = row["courseName"] as? String, !title.isEmpty,
                  let room = row["classroom"] as? String, let time = row["startTime"] as? String,
                  let fire = bridgeDate(row["alarmTime"]) else {
                throw BridgeFailure("INVALID_ARGUMENT", "Invalid class reminder.")
            }
            let start: Date
            if let raw = row["startAt"] {
                guard let parsed = bridgeDate(raw) else {
                    throw BridgeFailure("INVALID_ARGUMENT", "Invalid class start time.")
                }
                start = parsed
            } else {
                let minutes = bridgeNumber(row["remindMinutes"]) ?? 0
                guard (0...1_440).contains(minutes) else {
                    throw BridgeFailure("INVALID_ARGUMENT", "Invalid class reminder lead time.")
                }
                start = fire.addingTimeInterval(minutes * 60)
            }
            let identifier = prefix + digest("\(key)\u{0}\(start.timeIntervalSince1970)")
            guard seen.insert(identifier).inserted else { continue }
            let body = [time, room].filter { !$0.isEmpty }.joined(separator: " · ")
            alarms.append(ClassAlarm(id: identifier, title: String(title.prefix(200)),
                                     body: String(body.prefix(500)), fire: fire, start: start))
        }

        let pending = await center.pendingNotificationRequests()
        let previous = Set(pending.compactMap { request in
            request.identifier.hasPrefix(namespace == nil ? classPrefix : prefix) ? request.identifier : nil
        })
        let now = Date()
        let candidates = alarms.filter { $0.start > now }
        if !candidates.isEmpty { try await requirePermission() }
        let delivered: Set<String>
        if candidates.contains(where: { $0.fire <= now }) {
            delivered = Set(await center.deliveredNotifications().map { $0.request.identifier })
        } else {
            delivered = []
        }
        var scheduled = Set<String>()
        do {
            for alarm in candidates {
                if alarm.fire <= now, delivered.contains(alarm.id) { continue }
                if alarm.fire <= now, previous.contains(alarm.id) {
                    // Let the already-due OS request finish rather than postponing it.
                    scheduled.insert(alarm.id)
                    continue
                }
                let content = UNMutableNotificationContent()
                content.title = alarm.title
                content.body = alarm.body
                content.sound = .default
                content.userInfo = ["route": "schedule"]
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, alarm.fire.timeIntervalSinceNow), repeats: false)
                try await center.add(UNNotificationRequest(identifier: alarm.id, content: content, trigger: trigger))
                scheduled.insert(alarm.id)
            }
        } catch {
            center.removePendingNotificationRequests(withIdentifiers: Array(scheduled.subtracting(previous)))
            throw BridgeFailure("CAPABILITY_ERROR", "macOS could not schedule the class reminders.")
        }
        let obsolete = previous.subtracting(scheduled)
        if !obsolete.isEmpty { center.removePendingNotificationRequests(withIdentifiers: Array(obsolete)) }
        var result: [String: Any] = ["scheduled": scheduled.count]
        result["namespace"] = namespace
        return result
    }

    private func cancelClasses(_ payload: [String: Any]) async throws -> [String: Any] {
        let namespace = try optionalString(payload, "namespace", limit: 128)
        let prefix = namespace.map { classPrefix + digest($0) + ":" } ?? classPrefix
        _ = await removeNotifications { $0.identifier.hasPrefix(prefix) }
        var result: [String: Any] = ["cancelled": true]
        result["namespace"] = namespace
        return result
    }

    private func post(_ payload: [String: Any]) async throws -> [String: Any] {
        guard let title = payload["title"] as? String, !title.isEmpty,
              let channel = try optionalString(payload, "channelId", limit: 128) else {
            throw BridgeFailure("INVALID_ARGUMENT", "Notification channelId and title are required.")
        }
        let tag = try optionalString(payload, "tag", limit: 128)
        let id = try optionalID(payload)
        try await requirePermission()
        let notificationID = id ?? nextPostID
        if id == nil { nextPostID += 1 }
        let content = UNMutableNotificationContent()
        content.title = String(title.prefix(200))
        content.body = String(((payload["bigText"] ?? payload["body"]) as? String ?? "").prefix(500))
        if payload["silent"] as? Bool != true { content.sound = .default }
        var metadata: [String: Any] = ["id": notificationID, "channelId": channel,
                                       "autoCancel": payload["autoCancel"] as? Bool ?? true]
        metadata["tag"] = tag
        metadata["route"] = Self.safeRoute(from: payload["deepLink"] as? String)
        content.userInfo = metadata
        let identifier = postPrefix + digest("\(tag ?? "")\u{0}\(notificationID)")
        do {
            try await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
        } catch {
            throw BridgeFailure("CAPABILITY_ERROR", "macOS could not post the notification.")
        }
        let tagValue: Any = tag.map { $0 as Any } ?? NSNull()
        return ["id": notificationID, "tag": tagValue, "posted": true]
    }

    private func cancelPost(_ payload: [String: Any]) async throws -> [String: Any] {
        let id = try optionalID(payload)
        let tag = try optionalString(payload, "tag", limit: 128)
        let channel = try optionalString(payload, "channelId", limit: 128)
        guard id != nil || tag != nil || channel != nil else {
            throw BridgeFailure("INVALID_ARGUMENT", "Specify a notification id, tag or channelId.")
        }
        let count = await removeNotifications { request in
            guard request.identifier.hasPrefix(self.postPrefix) else { return false }
            let metadata = request.content.userInfo
            return (id == nil || metadata["id"] as? Int == id)
                && (tag == nil || metadata["tag"] as? String == tag)
                && (channel == nil || metadata["channelId"] as? String == channel)
        }
        return ["cancelled": count]
    }

    private func removeNotifications(where matches: (UNNotificationRequest) -> Bool) async -> Int {
        let pending = await center.pendingNotificationRequests().filter(matches).map(\.identifier)
        if !pending.isEmpty { center.removePendingNotificationRequests(withIdentifiers: pending) }
        let delivered = await center.deliveredNotifications().map(\.request).filter(matches).map(\.identifier)
        if !delivered.isEmpty { center.removeDeliveredNotifications(withIdentifiers: delivered) }
        return Set(pending).union(delivered).count
    }

    private func optionalString(_ payload: [String: Any], _ key: String, limit: Int) throws -> String? {
        guard let raw = payload[key] else { return nil }
        guard let value = raw as? String, !value.isEmpty, value.utf8.count <= limit else {
            throw BridgeFailure("INVALID_ARGUMENT", "Invalid notification field: \(key).")
        }
        return value
    }

    private func optionalID(_ payload: [String: Any]) throws -> Int? {
        guard let raw = payload["id"] else { return nil }
        guard let value = bridgeNumber(raw), let id = Int32(exactly: value) else {
            throw BridgeFailure("INVALID_ARGUMENT", "Invalid notification id.")
        }
        return Int(id)
    }

    private func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private nonisolated static func safeRoute(from link: String?) -> String? {
        guard let link, let parts = URLComponents(string: link), parts.scheme?.lowercased() == "orahako",
              parts.user == nil, parts.password == nil, parts.port == nil,
              parts.query == nil, parts.fragment == nil, parts.path.isEmpty || parts.path == "/",
              let route = parts.host else { return nil }
        return validatedRoute(route)
    }

    private nonisolated static func validatedRoute(_ value: String?) -> String? {
        guard let value, value.range(of: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$", options: .regularExpression) != nil else {
            return nil
        }
        return value
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        defer { completionHandler() }
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let request = response.notification.request
        if request.content.userInfo["autoCancel"] as? Bool != false {
            center.removeDeliveredNotifications(withIdentifiers: [request.identifier])
        }
        let route = Self.validatedRoute(request.content.userInfo["route"] as? String)
        DispatchQueue.main.async { [weak self] in self?.onOpen?(route) }
    }
}
