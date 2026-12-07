import Foundation

/// URLSession owns the connection and system TLS policy. JavaScript owns HTTP
/// status, redirect decisions, and session cookies.
final class HTTPTransport {
    private let allowedHosts: Set<String>
    private let session: URLSession

    init(allowlistURL: URL) throws {
        let hosts = try JSONDecoder().decode([String].self, from: Data(contentsOf: allowlistURL))
        guard !hosts.isEmpty, hosts.allSatisfy(Self.validAllowlistHost) else {
            throw BridgeFailure("INVALID_HTTP_CONFIGURATION", "Invalid native HTTP allowlist.")
        }
        allowedHosts = Set(hosts)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForResource = 120
        session = URLSession(configuration: configuration, delegate: RedirectDelegate(), delegateQueue: nil)
    }

    func stop() { session.invalidateAndCancel() }

    func perform(_ payload: [String: Any]) async throws -> [String: Any] {
        guard let rawURL = payload["url"] as? String,
              let parts = URLComponents(string: rawURL), let url = parts.url,
              let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host(percentEncoded: true)?.lowercased(), allowedHosts.contains(host),
              parts.user == nil, parts.password == nil,
              parts.port == nil || parts.port == (scheme == "https" ? 443 : 80),
              let method = payload["method"] as? String,
              Self.allowedMethods.contains(method),
              let headers = payload["headers"] as? [String: String] else {
            throw BridgeFailure("HTTP_REQUEST_DENIED", "Invalid or disallowed HTTP request.")
        }
        var timeout: TimeInterval = 30
        if let rawTimeout = payload["timeoutMs"] {
            guard let milliseconds = bridgeNumber(rawTimeout), milliseconds > 0, milliseconds <= 120_000 else {
                throw BridgeFailure("INVALID_ARGUMENT", "HTTP timeout must be between 0 and 120000 milliseconds.")
            }
            timeout = milliseconds / 1_000
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method
        request.httpShouldHandleCookies = false
        var names = Set<String>()
        for (name, value) in headers {
            let lower = name.lowercased()
            guard !name.isEmpty, name.utf8.allSatisfy(Self.headerToken.contains),
                  !Self.forbiddenHeaders.contains(lower), names.insert(lower).inserted,
                  !value.unicodeScalars.contains(where: { ($0.value < 32 && $0.value != 9) || $0.value == 127 }) else {
                throw BridgeFailure("INVALID_ARGUMENT", "Invalid HTTP headers.")
            }
            request.setValue(value, forHTTPHeaderField: name)
        }
        if let encoded = payload["bodyBase64"] {
            guard method != "GET" && method != "HEAD",
                  let text = encoded as? String,
                  let data = Data(base64Encoded: text) else {
                throw BridgeFailure("INVALID_ARGUMENT", "HTTP body must be base64 on a request method that supports a body.")
            }
            request.httpBody = data
        }

        let result: (Data, URLResponse)
        do {
            result = try await session.data(for: request)
        } catch {
            // Foundation's localized error descriptions may contain full URLs.
            throw BridgeFailure("HTTP_TRANSPORT_ERROR", "HTTP transport failed (code \((error as NSError).code)).")
        }
        guard let response = result.1 as? HTTPURLResponse, let finalURL = response.url else {
            throw BridgeFailure("HTTP_TRANSPORT_ERROR", "The server did not return an HTTP response.")
        }
        var responseHeaders: [String: Any] = [:]
        for (name, value) in response.allHeaderFields {
            // Preserve Foundation's joined Set-Cookie header; the JS CookieJar
            // splits it (including Expires dates) and decides what to persist.
            responseHeaders[String(describing: name).lowercased()] =
                (value as? [String]).map { $0 as Any } ?? String(describing: value)
        }
        return ["status": response.statusCode, "url": finalURL.absoluteString,
                "headers": responseHeaders, "bodyBase64": result.0.base64EncodedString()]
    }

    private final class RedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static func validAllowlistHost(_ host: String) -> Bool {
        !host.isEmpty && host.utf8.count <= 253
            && host.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
                !label.isEmpty && label.utf8.count <= 63 && label.first != "-" && label.last != "-"
                    && label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
            }
    }

    private static let headerToken = Set("!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ".utf8)
    private static let forbiddenHeaders: Set<String> = [
        "host", "content-length", "connection", "transfer-encoding", "upgrade",
        "proxy-authorization", "proxy-connection", "te", "trailer",
    ]
    private static let allowedMethods: Set<String> = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]
}
