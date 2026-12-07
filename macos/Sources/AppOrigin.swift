import Foundation

/// A stable origin for the bundled UI. The bridge is not an HTTP endpoint.
enum AppOrigin {
    static let host = "127.0.0.1"
    static let port: UInt16 = 17347
    static let authority = "\(host):\(port)"
    static let url = URL(string: "http://\(authority)/")!

    static func route(_ route: String) -> URL {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        parts.queryItems = [URLQueryItem(name: "route", value: route)]
        return parts.url!
    }

    static func contains(_ url: URL?) -> Bool {
        guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        return parts.scheme == "http" && parts.host == host && parts.port == Int(port)
            && parts.user == nil && parts.password == nil
    }
}
