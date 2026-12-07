import CryptoKit
import Foundation
import Security

/// The login Keychain protects the master key; routine reads and writes never
/// call Security.framework. NativeBridge confines all access to its serial storage queue.
final class SecureStore: @unchecked Sendable {
    static let unlockRequiredCode = "KEYCHAIN_UNLOCK_REQUIRED"

    private struct Vault {
        let key: SymmetricKey
        var entries: [String: String]
    }

    private static let keyMarker = Data("orahako:secure-store:v2:".utf8)
    private let service: String
    private var unlocked: Vault?
    private var unlockFailure: BridgeFailure?

    init(service: String) {
        self.service = service
    }

    func unlockInteractively() throws {
        if unlockFailure?.code == Self.unlockRequiredCode { unlockFailure = nil }
        _ = try vault(interactive: true)
    }

    func perform(_ operation: String, payload: [String: Any]) throws -> [String: Any] {
        guard let name = payload["name"] as? String, !name.isEmpty else {
            throw BridgeFailure("INVALID_ARGUMENT", "Storage item name is required.")
        }
        switch operation {
        case "storage.get":
            if let value = try vault().entries[name] { return ["value": value] }
            return ["value": NSNull()]
        case "storage.set":
            guard let value = payload["value"] as? String else {
                throw BridgeFailure("INVALID_ARGUMENT", "Storage item value must be a string.")
            }
            var next = try vault()
            if next.entries[name] != value {
                next.entries[name] = value
                try commit(next)
            }
            return [:]
        case "storage.remove":
            var next = try vault()
            if next.entries.removeValue(forKey: name) != nil { try commit(next) }
            return [:]
        default:
            throw BridgeFailure("INVALID_ARGUMENT", "Unknown secure storage operation.")
        }
    }

    private func vault(interactive: Bool = false) throws -> Vault {
        if let unlocked { return unlocked }
        // Don't retry denied background requests. Only a native user action
        // can clear an authorization failure and invoke a system prompt.
        if let unlockFailure { throw unlockFailure }
        do {
            let opened = try interactive ? openVault() : Self.withoutKeychainInteraction(openVault)
            unlocked = opened
            return opened
        } catch let failure as BridgeFailure {
            unlockFailure = failure
            throw failure
        }
    }

    private func openVault() throws -> Vault {
        let item = try readKeychainItem()
        if let item, item.starts(with: Self.keyMarker) {
            let keyData = item.dropFirst(Self.keyMarker.count)
            guard keyData.count == 32 else { throw Self.failure(errSecDecode) }
            let key = SymmetricKey(data: keyData)
            return Vault(key: key, entries: try readEncryptedEntries(key: key))
        }
        if let item {
            guard let legacy = try? JSONDecoder().decode([String: String].self, from: item) else {
                throw Self.failure(errSecDecode)
            }
            let opened = Vault(key: SymmetricKey(size: .bits256), entries: legacy)
            // Publish ciphertext first. If interrupted, the unchanged v1
            // item still has the original entries and can migrate again.
            try writeEncryptedEntries(opened)
            try writeKeychainItem(Self.encodeKey(opened.key), replacing: true)
            return opened
        }
        if let file = try? dataFile(), FileManager.default.fileExists(atPath: file.path) {
            throw BridgeFailure("KEYCHAIN_KEY_MISSING", "加密记录仍在，但登录钥匙串中的密钥缺失；不会覆盖原记录。")
        }
        let opened = Vault(key: SymmetricKey(size: .bits256), entries: [:])
        try writeKeychainItem(Self.encodeKey(opened.key), replacing: false)
        return opened
    }

    private static func withoutKeychainInteraction<T>(_ operation: () throws -> T) throws -> T {
        // Per-query LAContext interaction settings don't apply to the login
        // Keychain. Scope the legacy process setting to our serial vault operation.
        var previous = DarwinBoolean(false)
        try check(SecKeychainGetUserInteractionAllowed(&previous))
        guard previous.boolValue else { return try operation() }
        try check(SecKeychainSetUserInteractionAllowed(false))
        defer { _ = SecKeychainSetUserInteractionAllowed(true) }
        return try operation()
    }

    private func commit(_ next: Vault) throws {
        try writeEncryptedEntries(next)
        unlocked = next
    }

    private static func encodeKey(_ key: SymmetricKey) -> Data {
        key.withUnsafeBytes { keyMarker + Data($0) }
    }

    private var serviceBinding: Data { Data("\(service):secure-store.v2".utf8) }

    private func dataFile() throws -> URL {
        try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                    appropriateFor: nil, create: false)
            .appendingPathComponent(service, isDirectory: true)
            .appendingPathComponent("secure-store.v2", isDirectory: false)
    }

    private func readEncryptedEntries(key: SymmetricKey) throws -> [String: String] {
        do {
            let bytes = try Data(contentsOf: dataFile())
            let sealed = try AES.GCM.SealedBox(combined: bytes)
            let clear = try AES.GCM.open(sealed, using: key, authenticating: serviceBinding)
            return try JSONDecoder().decode([String: String].self, from: clear)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return [:] // The user has not written any credentials yet.
        } catch {
            throw BridgeFailure("SECURE_STORAGE_UNREADABLE", "无法读取或验证加密的本机凭据；原记录不会被覆盖。")
        }
    }

    private func writeEncryptedEntries(_ vault: Vault) throws {
        do {
            let file = try dataFile()
            let directory = file.deletingLastPathComponent()
            let files = FileManager.default
            try files.createDirectory(at: directory, withIntermediateDirectories: true,
                                      attributes: [.posixPermissions: 0o700])
            try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
            let clear = try JSONEncoder().encode(vault.entries)
            let sealed = try AES.GCM.seal(clear, using: vault.key, authenticating: serviceBinding)
            guard let combined = sealed.combined else { throw CocoaError(.fileWriteUnknown) }
            try combined.write(to: file, options: .atomic)
            try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        } catch {
            throw BridgeFailure("SECURE_STORAGE_WRITE_FAILED", "无法写入加密的本机凭据。请检查应用数据目录权限和可用空间。")
        }
    }

    private var itemQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: "secure-store.v1",
        ]
    }

    private func readKeychainItem() throws -> Data? {
        var query = itemQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        try Self.check(status)
        guard let data = result as? Data else { throw Self.failure(errSecDecode) }
        return data
    }

    private func writeKeychainItem(_ data: Data, replacing: Bool) throws {
        if replacing {
            let attributes = [kSecValueData as String: data] as CFDictionary
            try Self.check(SecItemUpdate(itemQuery as CFDictionary, attributes))
            return
        }

        // Local signing has no provisioning profile for the Data Protection
        // Keychain. Restrict the login-Keychain item to this signed app.
        var application: SecTrustedApplication?
        try Self.check(SecTrustedApplicationCreateFromPath(nil, &application))
        guard let application else { throw Self.failure(errSecInvalidItemRef) }
        var access: SecAccess?
        try Self.check(SecAccessCreate("酸橙盒 Secure Storage" as CFString, [application] as CFArray, &access))
        guard let access else { throw Self.failure(errSecInvalidItemRef) }
        var newItem = itemQuery
        newItem[kSecValueData as String] = data
        newItem[kSecAttrAccess as String] = access
        try Self.check(SecItemAdd(newItem as CFDictionary, nil))
    }

    private static func check(_ status: OSStatus) throws {
        if status != errSecSuccess { throw failure(status) }
    }

    private static func failure(_ status: OSStatus) -> BridgeFailure {
        let code: String
        let advice: String
        switch status {
        case errSecAuthFailed, errSecUserCanceled, errSecInteractionNotAllowed, errSecInteractionRequired:
            code = unlockRequiredCode
            advice = "请从「酸橙盒 → 解锁本机凭据…」授权恢复已保存的登录状态。"
        case errSecNotAvailable, errSecNoSuchKeychain, errSecNoDefaultKeychain:
            code = "KEYCHAIN_UNAVAILABLE"
            advice = "无法访问登录钥匙串，请检查系统钥匙串设置。"
        case errSecDecode:
            code = "KEYCHAIN_CORRUPT"
            advice = "无法读取钥匙串中的酸橙盒记录；原记录不会被覆盖。"
        default:
            code = "KEYCHAIN_ERROR"
            advice = "钥匙串操作未完成，请检查钥匙串状态和应用的签名身份。"
        }
        return BridgeFailure(code, "\(advice) (OSStatus \(status))")
    }
}
