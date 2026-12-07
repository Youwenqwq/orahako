import AppKit
import CoreFoundation
import WebKit

struct BridgeFailure: Error {
    let code: String
    let message: String

    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }

    var reply: String { "\(code): \(message)" }
}

func bridgeNumber(_ value: Any?) -> Double? {
    guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
          value.doubleValue.isFinite else { return nil }
    return value.doubleValue
}

func bridgeDate(_ value: Any?) -> Date? {
    guard let milliseconds = bridgeNumber(value), milliseconds > 0, milliseconds <= 253_402_300_799_000 else {
        return nil
    }
    return Date(timeIntervalSince1970: milliseconds / 1_000)
}

/// The only privileged interface. The loopback HTTP listener has no native endpoints.
@MainActor
final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "orahakoNative"
    weak var webView: WKWebView?
    var onKeychainFailure: ((BridgeFailure) -> Void)?
    private let transport: HTTPTransport
    private let notifications: NotifyBridge
    private let storage: SecureStore
    private let storageQueue = DispatchQueue(label: "me.uwen.orahako.macos.keychain", qos: .userInitiated)
    private var stopped = false
    private var nextLeaseToken: UInt64 = 1
    private var leases = Set<UInt64>()

    private enum Capability: String, CaseIterable {
        case agenda = "desktop.schedule"
        case notifications = "notifications.core"
        case classReminders = "reminders.classes"
        case files = "native.files"

        var methods: [String] {
            switch self {
            case .agenda: return ["clear", "setClasses"]
            case .notifications:
                return ["cancel", "cancelAll", "checkPermissions", "openNotificationSettings", "post", "requestPermissions"]
            case .classReminders: return ["cancel", "schedule"]
            case .files: return ["exportTextFile", "saveImageToGallery"]
            }
        }

        var descriptor: [String: Any] {
            ["id": rawValue, "version": 1, "methods": methods, "dependencies": [String](), "config": [String: Any]()]
        }
    }

    init(allowlistURL: URL, notifications: NotifyBridge) throws {
        guard let service = Bundle.main.bundleIdentifier, !service.isEmpty else {
            throw BridgeFailure("INVALID_BUNDLE", "No bundle identifier for secure storage.")
        }
        self.storage = SecureStore(service: service)
        self.transport = try HTTPTransport(allowlistURL: allowlistURL)
        self.notifications = notifications
    }

    func stop() {
        stopped = true
        leases.removeAll()
        transport.stop()
        webView = nil
    }

    // This is an AppKit user action, deliberately not part of the JavaScript bridge.
    func unlockSecureStorage() async throws {
        let storage = self.storage
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            storageQueue.async {
                continuation.resume(with: Result { try storage.unlockInteractively() })
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let frame = message.frameInfo
        guard !stopped, message.name == Self.handlerName, let webView, message.webView === webView,
              frame.isMainFrame, frame.securityOrigin.protocol == "http", frame.securityOrigin.host == AppOrigin.host,
              frame.securityOrigin.port == Int(AppOrigin.port), AppOrigin.contains(frame.request.url) else {
            replyHandler(nil, BridgeFailure("ACCESS_DENIED", "Native bridge access denied.").reply)
            return
        }
        guard let body = message.body as? [String: Any], let operation = body["operation"] as? String,
              let payload = body["payload"] as? [String: Any] else {
            replyHandler(nil, BridgeFailure("INVALID_ARGUMENT", "Invalid native request.").reply)
            return
        }

        Task { @MainActor in
            do {
                guard !stopped else { throw BridgeFailure("BRIDGE_STOPPED", "The app is closing.") }
                let result = try await perform(operation, payload: payload)
                if stopped {
                    replyHandler(nil, BridgeFailure("BRIDGE_STOPPED", "The app is closing.").reply)
                } else {
                    replyHandler(result, nil)
                }
            } catch let failure as BridgeFailure {
                replyHandler(nil, failure.reply)
                if !stopped, failure.code.hasPrefix("KEYCHAIN_") || failure.code.hasPrefix("SECURE_STORAGE_") {
                    onKeychainFailure?(failure)
                }
            } catch {
                replyHandler(nil, BridgeFailure("CAPABILITY_ERROR", "The native operation did not complete.").reply)
            }
        }
    }

    private func perform(_ operation: String, payload: [String: Any]) async throws -> [String: Any] {
        switch operation {
        case "http":
            return try await transport.perform(payload)
        case "storage.get", "storage.set", "storage.remove":
            let storage = self.storage
            return try await withCheckedThrowingContinuation { continuation in
                // Serialize vault changes. Initial unlock may wait for macOS; don't block AppKit.
                storageQueue.async {
                    continuation.resume(with: Result { try storage.perform(operation, payload: payload) })
                }
            }
        case "native.describe":
            return ["capabilities": Capability.allCases.map(\.descriptor)]
        case "native.acquire":
            let capability = try resolveCapability(payload)
            let token = nextLeaseToken
            nextLeaseToken += 1
            leases.insert(token)
            return ["token": String(token), "id": capability.rawValue, "version": 1, "dependencies": [String]()]
        case "native.release":
            guard let raw = payload["token"] as? String, let token = UInt64(raw) else {
                throw BridgeFailure("INVALID_ARGUMENT", "A valid capability lease token is required.")
            }
            return ["released": leases.remove(token) != nil]
        case "native.invoke":
            let capability = try resolveCapability(payload)
            guard let method = payload["method"] as? String, !method.isEmpty else {
                throw BridgeFailure("INVALID_ARGUMENT", "Capability method is required.")
            }
            guard capability.methods.contains(method) else {
                throw BridgeFailure("UNKNOWN_METHOD", "This native method is not supported on macOS.")
            }
            let arguments: [String: Any]
            if let raw = payload["payload"], !(raw is NSNull) {
                guard let parsed = raw as? [String: Any] else {
                    throw BridgeFailure("INVALID_ARGUMENT", "Capability payload must be an object.")
                }
                arguments = parsed
            } else {
                arguments = [:]
            }
            switch capability {
            case .agenda:
                if method == "setClasses" { return try StatusBarController.shared.setClasses(arguments) }
                StatusBarController.shared.clear()
                return [:]
            case .notifications, .classReminders:
                return try await notifications.perform(capability.rawValue, method, payload: arguments)
            case .files:
                return try await NativeFiles.perform(method, payload: arguments, in: webView)
            }
        default:
            throw BridgeFailure("UNKNOWN_OPERATION", "Unsupported native operation.")
        }
    }

    private func resolveCapability(_ payload: [String: Any]) throws -> Capability {
        guard let reference = payload["id"] as? String, !reference.isEmpty else {
            throw BridgeFailure("INVALID_ARGUMENT", "Capability id is required.")
        }
        let id = reference.hasSuffix("@1") ? String(reference.dropLast(2)) : reference
        guard let capability = Capability(rawValue: id) else {
            throw BridgeFailure("UNKNOWN_CAPABILITY", "This native capability is not supported on macOS.")
        }
        return capability
    }
}
