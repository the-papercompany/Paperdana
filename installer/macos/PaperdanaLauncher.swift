import AppKit
import Darwin
import Foundation
import Security
import WebKit

private let kDefaultPort = 8282
private let kBridgeHandlerName = "paperdana"

// MARK: - Color Helpers

private extension NSColor {
    convenience init?(hexString: String) {
        var cleaned = hexString.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("#") {
            cleaned.removeFirst()
        }
        guard cleaned.count == 6, let rgb = UInt64(cleaned, radix: 16) else {
            return nil
        }
        let r = CGFloat((rgb >> 16) & 0xFF) / 255.0
        let g = CGFloat((rgb >> 8) & 0xFF) / 255.0
        let b = CGFloat(rgb & 0xFF) / 255.0
        self.init(srgbRed: r, green: g, blue: b, alpha: 1.0)
    }
}

final class PaperdanaMainWebView: WKWebView {
    var lastMouseDownEvent: NSEvent?

    override func mouseDown(with event: NSEvent) {
        lastMouseDownEvent = event
        super.mouseDown(with: event)
    }
}

// MARK: - Brand Assets & Theme Palette

struct PaperdanaThemePalette {
    let isDark: Bool
    let bg: String
    let surface: String
    let cardBg: String
    let inputBg: String
    let border: String
    let borderStrong: String
    let textBright: String
    let textMain: String
    let textMuted: String
    let accent: String
    let accentHover: String
    let accentSoft: String
    let accentText: String
    let danger: String
    let dangerBg: String
    let gradStart: String
    let gradEnd: String

    static func resolve(mode: String, style: String) -> PaperdanaThemePalette {
        let isDark = (mode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "dark")
        let st = style.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        if isDark {
            let textBright = "#fbf9f5"
            let textMain = "#e7e0d3"
            let textMuted = "#a89c8e"
            let danger = "#ef4444"
            let dangerBg = "rgba(239, 68, 68, 0.14)"
            if st == "solarized" {
                return PaperdanaThemePalette(
                    isDark: true, bg: "#002b36", surface: "#073642", cardBg: "#05303b", inputBg: "#00252f",
                    border: "#154957", borderStrong: "#236070", textBright: textBright, textMain: textMain, textMuted: textMuted,
                    accent: "#268bd2", accentHover: "#389ce3", accentSoft: "rgba(38, 139, 210, 0.16)", accentText: "#ffffff",
                    danger: danger, dangerBg: dangerBg, gradStart: "#268bd2", gradEnd: "#6c71c4"
                )
            }
            if st == "obsidian" {
                return PaperdanaThemePalette(
                    isDark: true, bg: "#0d0f15", surface: "#12141c", cardBg: "#171a24", inputBg: "#0d0f15",
                    border: "#282d3d", borderStrong: "#3a4157", textBright: textBright, textMain: textMain, textMuted: textMuted,
                    accent: "#6366f1", accentHover: "#818cf8", accentSoft: "rgba(99, 102, 241, 0.16)", accentText: "#ffffff",
                    danger: danger, dangerBg: dangerBg, gradStart: "#818cf8", gradEnd: "#6366f1"
                )
            }
            if st == "dana" {
                return PaperdanaThemePalette(
                    isDark: true, bg: "#141210", surface: "#1c1917", cardBg: "#221e1b", inputBg: "#141210",
                    border: "#38322c", borderStrong: "#4c443c", textBright: textBright, textMain: textMain, textMuted: textMuted,
                    accent: "#c2410c", accentHover: "#ea580c", accentSoft: "rgba(234, 88, 12, 0.14)", accentText: "#fbf9f5",
                    danger: danger, dangerBg: dangerBg, gradStart: "#ea580c", gradEnd: "#9a3412"
                )
            }
            return PaperdanaThemePalette(
                isDark: true, bg: "#191513", surface: "#231d1a", cardBg: "#26201c", inputBg: "#191513",
                border: "#3c332d", borderStrong: "#50453e", textBright: "#faf5ef", textMain: "#e6dcd2", textMuted: "#b3a293",
                accent: "#b28464", accentHover: "#c49574", accentSoft: "rgba(214, 174, 142, 0.15)", accentText: "#fffdf9",
                danger: "#eb938c", dangerBg: "rgba(235, 147, 140, 0.14)", gradStart: "#d1a482", gradEnd: "#916649"
            )
        }

        let danger = "#b84a42"
        let dangerBg = "rgba(184, 74, 66, 0.08)"
        if st == "solarized" {
            return PaperdanaThemePalette(
                isDark: false, bg: "#fdf6e3", surface: "#eee8d5", cardBg: "#f5efdc", inputBg: "#fdf6e3",
                border: "#d9d0b8", borderStrong: "#c2b89e", textBright: "#073642", textMain: "#3b4c52", textMuted: "#586e75",
                accent: "#268bd2", accentHover: "#1d74b3", accentSoft: "rgba(38, 139, 210, 0.10)", accentText: "#ffffff",
                danger: "#b91c1c", dangerBg: "rgba(185, 28, 28, 0.08)", gradStart: "#268bd2", gradEnd: "#2aa198"
            )
        }
        if st == "clean" {
            return PaperdanaThemePalette(
                isDark: false, bg: "#f8fafc", surface: "#ffffff", cardBg: "#f8fafc", inputBg: "#ffffff",
                border: "#e2e8f0", borderStrong: "#cbd5e1", textBright: "#0f172a", textMain: "#334155", textMuted: "#64748b",
                accent: "#2563eb", accentHover: "#1d4ed8", accentSoft: "rgba(37, 99, 235, 0.09)", accentText: "#ffffff",
                danger: "#b91c1c", dangerBg: "rgba(185, 28, 28, 0.08)", gradStart: "#2563eb", gradEnd: "#1d4ed8"
            )
        }
        if st == "dana" {
            return PaperdanaThemePalette(
                isDark: false, bg: "#fbf9f5", surface: "#f7f3e9", cardBg: "#fbf9f5", inputBg: "#ffffff",
                border: "#ded6c3", borderStrong: "#cbc0aa", textBright: "#1c1917", textMain: "#3f372e", textMuted: "#574c3f",
                accent: "#9a3412", accentHover: "#b45309", accentSoft: "rgba(154, 52, 18, 0.09)", accentText: "#fbf9f5",
                danger: "#b91c1c", dangerBg: "rgba(185, 28, 28, 0.08)", gradStart: "#c2410c", gradEnd: "#6b220a"
            )
        }
        return PaperdanaThemePalette(
            isDark: false, bg: "#fdfbf8", surface: "#f7f2eb", cardBg: "#fdfbf8", inputBg: "#ffffff",
            border: "#dfd5c8", borderStrong: "#ccc0b0", textBright: "#281f1a", textMain: "#473a31", textMuted: "#736052",
            accent: "#966b4e", accentHover: "#7f573e", accentSoft: "rgba(150, 107, 78, 0.10)", accentText: "#fffdf9",
            danger: danger, dangerBg: dangerBg, gradStart: "#bc8d6b", gradEnd: "#7f573e"
        )
    }

    var surfaceColor: NSColor {
        NSColor(hexString: surface) ?? (isDark ? .windowBackgroundColor : .controlBackgroundColor)
    }

    var bgColor: NSColor {
        NSColor(hexString: bg) ?? surfaceColor
    }
}

enum PaperdanaBrandAssets {
    static func resolveAppRootDir() -> URL? {
        let env = ProcessInfo.processInfo.environment
        if let envApp = env["PAPERDANA_APP_ROOT"], !envApp.isEmpty {
            return URL(fileURLWithPath: envApp, isDirectory: true)
        }
        return Bundle.main.resourceURL?.appendingPathComponent("app", isDirectory: true)
    }

    static let outfitFontCSS: String = {
        guard let appRoot = resolveAppRootDir() else {
            return ""
        }
        let weights = ["400", "600", "700", "800"]
        var rules: [String] = []
        for weight in weights {
            let fontUrl = appRoot
                .appendingPathComponent("static", isDirectory: true)
                .appendingPathComponent("fonts", isDirectory: true)
                .appendingPathComponent("outfit", isDirectory: true)
                .appendingPathComponent("outfit-latin-\(weight)-normal.woff2")
            guard let data = try? Data(contentsOf: fontUrl), !data.isEmpty else {
                continue
            }
            let b64 = data.base64EncodedString()
            rules.append("""
            @font-face {
              font-family: 'Outfit';
              font-style: normal;
              font-weight: \(weight);
              font-display: swap;
              src: url('data:font/woff2;base64,\(b64)') format('woff2');
            }
            """)
        }
        return rules.joined(separator: "\n")
    }()

    static func brandEmblemSVG(gradId: String, palette: PaperdanaThemePalette, cssClass: String = "brand-icon") -> String {
        return """
        <svg class="\(cssClass)" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <linearGradient id="\(gradId)" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="\(palette.gradStart)" />
              <stop offset="100%" stop-color="\(palette.gradEnd)" />
            </linearGradient>
          </defs>
          <path d="M20 0 H72 L100 28 V80 A20 20 0 0 1 80 100 H20 A20 20 0 0 1 0 80 V20 A20 20 0 0 1 20 0 Z" fill="url(#\(gradId))" />
          <g fill="#fdf6e3">
            <path d="M23 65 V55 H32.2 Q34.1 55 35.6 54.3 Q37.1 53.6 38.0 52.3 Q38.9 51.0 38.9 49.5 Q38.9 48.0 38.0 46.8 Q37.1 45.6 35.6 45.0 Q34.1 44.5 32.2 44.5 H23 V35 H34.4 Q39.0 35 42.6 36.8 Q46.1 38.5 48.1 41.8 Q50.1 45.0 50.1 49.6 Q50.1 54.1 48.1 57.4 Q46.1 60.7 42.6 62.8 Q39.0 65.0 34.4 65.0 Z M15 80 V35 H25 V80 Z" />
            <path d="M67.0 80.5 Q62.3 80.5 58.8 78.4 Q55.3 76.2 53.3 72.5 Q51.3 68.8 51.3 64.0 Q51.3 59.2 53.3 55.5 Q55.3 51.8 58.8 49.7 Q62.2 47.6 67.0 47.6 Q70.0 47.6 72.6 48.7 Q75.2 49.8 76.9 51.7 Q78.6 53.6 79.0 56.1 V71.4 Q78.6 73.8 76.9 76.0 Q75.2 78.1 72.6 79.3 Q70.0 80.5 67.0 80.5 Z M69.0 70.5 Q70.9 70.5 72.3 69.7 Q73.7 68.8 74.5 67.4 Q75.3 65.9 75.3 64.0 Q75.3 62.1 74.5 60.7 Q73.7 59.3 72.3 58.4 Q70.9 57.5 69.1 57.5 Q67.3 57.5 65.9 58.4 Q64.5 59.3 63.7 60.7 Q62.9 62.2 62.9 64.0 Q62.9 65.9 63.7 67.3 Q64.4 68.8 65.9 69.6 Q67.3 70.5 69.0 70.5 Z M85 80 H75 V71.4 L76.6 63.6 L75 56.0 V34 H85 Z" />
          </g>
          <path d="M72 0 V20 A8 8 0 0 0 80 28 H100 V31.5 H79 A9.5 9.5 0 0 1 69.5 22 V3 Z" fill="#002b36" fill-opacity="0.16" />
          <path d="M72 0 V20 A8 8 0 0 0 80 28 H100 Z" fill="#fdf6e3" />
        </svg>
        """
    }
}

// MARK: - Remote Target Store & Verifier

struct ClientRemoteEntry {
    var url: String
    var label: String
}

struct ClientTargetConfig {
    var mode: String = "local"
    var remoteUrl: String = ""
    var remoteLabel: String = ""
    var recentRemotes: [ClientRemoteEntry] = []
}

enum RemoteServerProbeKind {
    case verifiedPaperdana
    case authGate
    case hostNotAllowed
    case notPaperdanaServer
    case unreachable
}

struct RemoteServerProbeResult {
    let kind: RemoteServerProbeKind
    let message: String
}

enum ClientTargetStore {
    static func configFileURL(in hostConfigDir: URL) -> URL {
        hostConfigDir.appendingPathComponent("client_target.json")
    }

    static func load(hostConfigDir: URL) -> ClientTargetConfig {
        var cfg = ClientTargetConfig()
        let url = configFileURL(in: hostConfigDir)
        guard let data = try? Data(contentsOf: url),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return cfg
        }

        if let rawMode = dict["mode"] as? String,
           rawMode.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "remote" {
            cfg.mode = "remote"
        }
        if let rawUrl = dict["remote_url"] as? String {
            cfg.remoteUrl = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let rawLabel = dict["remote_label"] as? String {
            cfg.remoteLabel = rawLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let rawRecent = dict["recent_remotes"] as? [[String: Any]] {
            for item in rawRecent {
                let u = (item["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let l = (item["label"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !u.isEmpty {
                    cfg.recentRemotes.append(ClientRemoteEntry(url: u, label: l))
                }
            }
        }
        if cfg.mode == "remote" && cfg.remoteUrl.isEmpty {
            cfg.mode = "local"
        }
        return cfg
    }

    static func save(hostConfigDir: URL, config: ClientTargetConfig) {
        var working = config
        try? FileManager.default.createDirectory(at: hostConfigDir, withIntermediateDirectories: true)

        let trimmedUrl = working.remoteUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedLabel = working.remoteLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        if working.mode == "remote" && !trimmedUrl.isEmpty {
            var nextRecent: [ClientRemoteEntry] = [ClientRemoteEntry(url: trimmedUrl, label: trimmedLabel)]
            for entry in working.recentRemotes {
                let u = entry.url.trimmingCharacters(in: .whitespacesAndNewlines)
                if u.isEmpty || u.caseInsensitiveCompare(trimmedUrl) == .orderedSame {
                    continue
                }
                nextRecent.append(ClientRemoteEntry(url: u, label: entry.label.trimmingCharacters(in: .whitespacesAndNewlines)))
                if nextRecent.count >= 8 {
                    break
                }
            }
            working.recentRemotes = nextRecent
        }

        let recentPayload: [[String: String]] = working.recentRemotes.map {
            ["url": $0.url, "label": $0.label]
        }
        let payload: [String: Any] = [
            "mode": (working.mode == "remote") ? "remote" : "local",
            "remote_url": trimmedUrl,
            "remote_label": trimmedLabel,
            "recent_remotes": recentPayload,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted]) {
            try? data.write(to: configFileURL(in: hostConfigDir), options: .atomic)
        }
    }

    static func removeRecentRemote(hostConfigDir: URL, url targetUrl: String) -> ClientTargetConfig {
        let cleanTarget = targetUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var cfg = load(hostConfigDir: hostConfigDir)
        guard !cleanTarget.isEmpty else { return cfg }
        cfg.recentRemotes = cfg.recentRemotes.filter { entry in
            let u = entry.url.trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            return u.caseInsensitiveCompare(cleanTarget) != .orderedSame
        }
        let recentPayload: [[String: String]] = cfg.recentRemotes.map {
            ["url": $0.url, "label": $0.label]
        }
        let payload: [String: Any] = [
            "mode": (cfg.mode == "remote") ? "remote" : "local",
            "remote_url": cfg.remoteUrl.trimmingCharacters(in: .whitespacesAndNewlines),
            "remote_label": cfg.remoteLabel.trimmingCharacters(in: .whitespacesAndNewlines),
            "recent_remotes": recentPayload,
        ]
        try? FileManager.default.createDirectory(at: hostConfigDir, withIntermediateDirectories: true)
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted]) {
            try? data.write(to: configFileURL(in: hostConfigDir), options: .atomic)
        }
        ClientRemoteKeyStore.deleteKey(url: targetUrl)
        return cfg
    }

    static func tryNormalizeRemoteUrl(_ raw: String) -> (normalized: String, needsPlainHttpConfirm: Bool, error: String?) {
        var candidate = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if candidate.isEmpty {
            return ("", false, "원격 서버 주소를 입력해 주세요.")
        }

        if !candidate.contains("://") {
            if looksLikeLocalOrIpHost(candidate) {
                candidate = "http://" + candidate
            } else {
                return ("", false, "http:// 또는 https:// 로 시작하는 전체 주소를 입력해 주세요.")
            }
        }

        guard let components = URLComponents(string: candidate),
              let scheme = components.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = components.host, !host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let url = components.url else {
            return ("", false, "올바른 URL 형식이 아닙니다. http:// 또는 https:// 주소를 확인해 주세요.")
        }

        let needsPlainHttpConfirm = (scheme == "http" && !isLocalOrPrivateNetworkHost(host))
        var normalized = url.absoluteString
        while normalized.hasSuffix("/") {
            normalized.removeLast()
        }
        return (normalized, needsPlainHttpConfirm, nil)
    }

    private static func looksLikeLocalOrIpHost(_ text: String) -> Bool {
        let hostPart = text.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? text
        let lower = hostPart.lowercased()
        if lower.hasPrefix("localhost") || lower.hasPrefix("[") {
            return true
        }
        let withoutPort = hostPart.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? hostPart
        if isValidIPv4(withoutPort) != nil || isValidIPv6(withoutPort) != nil {
            return true
        }
        return !withoutPort.contains(".") || withoutPort.lowercased().hasSuffix(".local") || withoutPort.lowercased().hasSuffix(".lan")
    }

    static func isLocalOrPrivateNetworkHost(_ host: String) -> Bool {
        var h = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if h.hasPrefix("[") && h.hasSuffix("]") && h.count >= 2 {
            h.removeFirst()
            h.removeLast()
        }
        if h == "localhost" || h == "::1" || h.hasSuffix(".local") || h.hasSuffix(".lan") || !h.contains(".") {
            return true
        }
        if let v4 = isValidIPv4(h) {
            let b0 = v4[0], b1 = v4[1]
            if b0 == 10 || b0 == 127 { return true }
            if b0 == 172 && b1 >= 16 && b1 <= 31 { return true }
            if b0 == 192 && b1 == 168 { return true }
            if b0 == 169 && b1 == 254 { return true }
            if b0 == 100 && b1 >= 64 && b1 <= 127 { return true }
            return false
        }
        if let v6 = isValidIPv6(h) {
            // ::1
            if v6.dropLast().allSatisfy({ $0 == 0 }) && v6.last == 1 { return true }
            // fe80::/10 link-local or fc00::/7 ULA
            if v6[0] == 0xfe && (v6[1] & 0xc0) == 0x80 { return true }
            if (v6[0] & 0xfe) == 0xfc { return true }
            return false
        }
        return false
    }

    private static func isValidIPv4(_ str: String) -> [UInt8]? {
        var addr = in_addr()
        if str.withCString({ inet_pton(AF_INET, $0, &addr) }) == 1 {
            let v = UInt32(bigEndian: addr.s_addr)
            return [UInt8((v >> 24) & 0xFF), UInt8((v >> 16) & 0xFF), UInt8((v >> 8) & 0xFF), UInt8(v & 0xFF)]
        }
        return nil
    }

    private static func isValidIPv6(_ str: String) -> [UInt8]? {
        var addr = in6_addr()
        if str.withCString({ inet_pton(AF_INET6, $0, &addr) }) == 1 {
            return withUnsafeBytes(of: &addr) { Array($0) }
        }
        return nil
    }
}

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

enum RemoteServerVerifier {
    static func isKnownAuthGateUrl(_ target: URL, originalBase: URL?) -> Bool {
        let host = (target.host ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if host.isEmpty { return false }
        if host.hasSuffix(".cloudflareaccess.com") || host == "cloudflareaccess.com" ||
            host == "login.cloudflare.com" || host == "sso.cloudflare.com" ||
            host.hasSuffix(".auth0.com") || host.hasSuffix(".okta.com") ||
            host.hasSuffix(".duosecurity.com") || host.hasSuffix(".onelogin.com") ||
            host.hasSuffix(".pingidentity.com") || host.hasSuffix(".jumpcloud.com") ||
            host == "accounts.google.com" || host == "accounts.youtube.com" ||
            host == "login.microsoftonline.com" || host == "login.live.com" ||
            host == "appleid.apple.com" || host == "idmsa.apple.com" {
            return true
        }
        let path = target.path.lowercased()
        if host == "dash.cloudflare.com" {
            if path.hasPrefix("/login") || path.hasPrefix("/oauth") || path.hasPrefix("/sso") ||
                path.hasPrefix("/sign-up") || path.hasPrefix("/two-factor") || path.hasPrefix("/cdn-cgi") {
                return true
            }
        }
        if host == "github.com" && (path.hasPrefix("/login") || path.hasPrefix("/sessions")) {
            return true
        }
        if let baseHost = originalBase?.host?.lowercased(),
           host == baseHost,
           path.hasPrefix("/cdn-cgi/access") {
            return true
        }
        return false
    }

    static func isTrustedAuthRedirectUrl(_ target: URL) -> Bool {
        let host = (target.host ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if host.isEmpty { return false }
        if isKnownAuthGateUrl(target, originalBase: nil) { return true }
        return host.hasSuffix(".google.com") || host.hasSuffix(".googleusercontent.com") ||
            host.hasSuffix(".microsoftonline.com") || host.hasSuffix(".msftauth.net") ||
            host.hasSuffix(".okta.com") || host.hasSuffix(".oktacdn.com") ||
            host.hasSuffix(".auth0.com") || host.hasSuffix(".duosecurity.com") ||
            host.hasSuffix(".apple.com")
    }

    private static func isPaperdanaJson(_ data: Data) -> Bool {
        guard let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return false
        }
        if let app = dict["app"] as? String, app.caseInsensitiveCompare("Paperdana") == .orderedSame,
           let ver = dict["version"] as? String, !ver.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return true
        }
        return false
    }

    private static func effectivePort(for url: URL) -> Int {
        if let p = url.port { return p }
        return (url.scheme?.lowercased() == "https") ? 443 : 80
    }

    private static func probeSingleEndpoint(
        endpointUrl: String,
        baseUrl: URL,
        cookieHeader: String? = nil,
        completion: @escaping (RemoteServerProbeResult) -> Void
    ) {
        guard let initialUrl = URL(string: endpointUrl) else {
            completion(RemoteServerProbeResult(kind: .notPaperdanaServer, message: "잘못된 주소입니다."))
            return
        }

        func step(url currentUrl: URL, hop: Int) {
            if hop >= 3 {
                completion(RemoteServerProbeResult(kind: .notPaperdanaServer, message: "이 주소는 Paperdana 서버가 아닙니다."))
                return
            }

            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForRequest = 4.0
            config.timeoutIntervalForResource = 5.0
            let delegate = NoRedirectSessionDelegate()
            let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)

            var req = URLRequest(url: currentUrl)
            req.httpMethod = "GET"
            req.setValue("Paperdana-Client/1.0", forHTTPHeaderField: "User-Agent")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            if let cookieHeader = cookieHeader, !cookieHeader.isEmpty {
                req.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
            }

            let task = session.dataTask(with: req) { data, response, error in
                defer { session.finishTasksAndInvalidate() }
                if error != nil {
                    completion(RemoteServerProbeResult(kind: .unreachable, message: "서버에 연결할 수 없습니다."))
                    return
                }
                guard let http = response as? HTTPURLResponse else {
                    completion(RemoteServerProbeResult(kind: .unreachable, message: "서버에 연결할 수 없습니다."))
                    return
                }

                let code = http.statusCode
                if let cfDomain = http.value(forHTTPHeaderField: "CF-Access-Domain"),
                   !cfDomain.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    completion(RemoteServerProbeResult(kind: .authGate, message: ""))
                    return
                }

                if (300..<400).contains(code) {
                    let loc = http.value(forHTTPHeaderField: "Location") ?? ""
                    if let nextUrl = URL(string: loc, relativeTo: currentUrl)?.absoluteURL {
                        if isKnownAuthGateUrl(nextUrl, originalBase: baseUrl) {
                            completion(RemoteServerProbeResult(kind: .authGate, message: ""))
                            return
                        }
                        let schemeDowngrade = (currentUrl.scheme?.lowercased() == "https") && (nextUrl.scheme?.lowercased() == "http")
                        if !schemeDowngrade &&
                            (nextUrl.host ?? "").caseInsensitiveCompare(currentUrl.host ?? "") == .orderedSame &&
                            effectivePort(for: nextUrl) == effectivePort(for: currentUrl) {
                            step(url: nextUrl, hop: hop + 1)
                            return
                        }
                    }
                    completion(RemoteServerProbeResult(kind: .notPaperdanaServer, message: "이 주소는 Paperdana 서버가 아닙니다."))
                    return
                }

                if code == 421 {
                    completion(RemoteServerProbeResult(
                        kind: .hostNotAllowed,
                        message: "Paperdana 서버에 연결되었으나, 호스트 서버의 '허용 도메인'에 이 주소가 등록되지 않았습니다."
                    ))
                    return
                }

                if code == 401 || code == 403 {
                    let wwwAuth = http.value(forHTTPHeaderField: "WWW-Authenticate") ?? ""
                    if !wwwAuth.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        completion(RemoteServerProbeResult(kind: .authGate, message: ""))
                        return
                    }
                }

                if code == 200, let data = data {
                    if isPaperdanaJson(data) {
                        completion(RemoteServerProbeResult(kind: .verifiedPaperdana, message: ""))
                        return
                    }
                    let bodyText = String(data: data.prefix(4096), encoding: .utf8) ?? ""
                    let hasCfAccessMarker =
                        (bodyText.range(of: "cdn-cgi/access", options: .caseInsensitive) != nil) ||
                        (bodyText.range(of: "cloudflareaccess.com", options: .caseInsensitive) != nil &&
                         bodyText.range(of: "Cloudflare Access", options: .caseInsensitive) != nil)
                    if hasCfAccessMarker {
                        completion(RemoteServerProbeResult(kind: .authGate, message: ""))
                        return
                    }
                }

                completion(RemoteServerProbeResult(
                    kind: .notPaperdanaServer,
                    message: "이 주소는 Paperdana 서버가 아닙니다. Paperdana가 실행 중인 주소를 입력해 주세요."
                ))
            }
            task.resume()
        }

        step(url: initialUrl, hop: 0)
    }

    static func probePaperdanaServer(
        _ normalizedBaseUrl: String,
        cookieHeader: String? = nil,
        completion: @escaping (RemoteServerProbeResult) -> Void
    ) {
        guard let baseUrl = URL(string: normalizedBaseUrl) else {
            completion(RemoteServerProbeResult(kind: .notPaperdanaServer, message: "올바른 URL 형식이 아닙니다."))
            return
        }
        var cleanBase = normalizedBaseUrl
        while cleanBase.hasSuffix("/") { cleanBase.removeLast() }

        probeSingleEndpoint(endpointUrl: cleanBase + "/api/version", baseUrl: baseUrl, cookieHeader: cookieHeader) { verRes in
            switch verRes.kind {
            case .verifiedPaperdana, .authGate, .hostNotAllowed, .unreachable:
                completion(verRes)
            case .notPaperdanaServer:
                probeSingleEndpoint(endpointUrl: cleanBase + "/api/system/ping", baseUrl: baseUrl, cookieHeader: cookieHeader) { pingRes in
                    switch pingRes.kind {
                    case .verifiedPaperdana, .authGate, .hostNotAllowed:
                        completion(pingRes)
                    default:
                        completion(verRes)
                    }
                }
            }
        }
    }
}

enum ClientRemoteKeyStore {
    private static let kService = "com.paperdana.remote-key"

    private static func normalizeAccount(_ rawUrl: String) -> String {
        rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .lowercased()
    }

    static func hasKey(url: String) -> Bool {
        let account = normalizeAccount(url)
        guard !account.isEmpty else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: kService,
            kSecAttrAccount as String: account,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        return SecItemCopyMatching(query as CFDictionary, nil) == errSecSuccess
    }

    static func loadKey(url: String) -> String? {
        let account = normalizeAccount(url)
        guard !account.isEmpty else { return nil }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: kService,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        let str = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return str.isEmpty ? nil : str
    }

    static func saveKey(url: String, key: String) {
        let account = normalizeAccount(url)
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !account.isEmpty else { return }
        if trimmed.isEmpty {
            deleteKey(url: url)
            return
        }
        guard let data = trimmed.data(using: .utf8) else { return }
        deleteKey(url: url)
        let attrs: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: kService,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let addStatus = SecItemAdd(attrs as CFDictionary, nil)
        if addStatus != errSecSuccess {
            NSLog("[Paperdana] Keychain SecItemAdd failed (OSStatus=%d)", Int(addStatus))
        }
    }

    static func deleteKey(url: String) {
        let account = normalizeAccount(url)
        guard !account.isEmpty else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: kService,
            kSecAttrAccount as String: account,
        ]
        let delStatus = SecItemDelete(query as CFDictionary)
        if delStatus != errSecSuccess && delStatus != errSecItemNotFound {
            NSLog("[Paperdana] Keychain SecItemDelete failed (OSStatus=%d)", Int(delStatus))
        }
    }
}

// MARK: - Connection Target Configuration Dialog

final class ConnectionTargetWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private static let kHandlerName = "pdConnect"

    private let hostConfigDir: URL
    private var workingConfig: ClientTargetConfig
    private let themeMode: String
    private let themeStyle: String
    private let onCompleted: (ClientTargetConfig?) -> Void

    private var webView: WKWebView?
    private var isProbing = false
    private var finished = false

    init(
        hostConfigDir: URL,
        currentConfig: ClientTargetConfig,
        themeMode: String,
        themeStyle: String,
        onCompleted: @escaping (ClientTargetConfig?) -> Void
    ) {
        self.hostConfigDir = hostConfigDir
        self.workingConfig = currentConfig
        self.themeMode = (themeMode == "dark") ? "dark" : "light"
        self.themeStyle = themeStyle.isEmpty ? "dana" : themeStyle
        self.onCompleted = onCompleted

        let initHeight: CGFloat = currentConfig.recentRemotes.isEmpty ? 520 : 596
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 452, height: initHeight),
            styleMask: [.titled, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        panel.title = "서버 연결 설정"
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isMovableByWindowBackground = true
        panel.isReleasedWhenClosed = false
        panel.standardWindowButton(.closeButton)?.isHidden = true
        panel.standardWindowButton(.miniaturizeButton)?.isHidden = true
        panel.standardWindowButton(.zoomButton)?.isHidden = true

        let palette = PaperdanaThemePalette.resolve(mode: self.themeMode, style: self.themeStyle)
        panel.appearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua)
        panel.backgroundColor = palette.surfaceColor

        super.init(window: panel)
        panel.delegate = self

        let wvConfig = WKWebViewConfiguration()
        wvConfig.userContentController.add(self, name: Self.kHandlerName)

        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 452, height: initHeight), configuration: wvConfig)
        wv.autoresizingMask = [.width, .height]
        wv.navigationDelegate = self
        panel.contentView = wv
        self.webView = wv

        wv.loadHTMLString(buildHTML(), baseURL: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func jsonLiteral(_ value: Any) -> String {
        if let arr = value as? [Any],
           let data = try? JSONSerialization.data(withJSONObject: arr, options: []),
           let str = String(data: data, encoding: .utf8) {
            return str
        }
        if let dict = value as? [String: Any],
           let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
           let str = String(data: data, encoding: .utf8) {
            return str
        }
        if let s = value as? String,
           let data = try? JSONSerialization.data(withJSONObject: [s], options: []),
           let arr = String(data: data, encoding: .utf8),
           arr.count >= 2 {
            return String(arr.dropFirst().dropLast())
        }
        return "\"\""
    }

    private func buildHTML() -> String {
        let p = PaperdanaThemePalette.resolve(mode: themeMode, style: themeStyle)

        let recentPayload: [[String: Any]] = workingConfig.recentRemotes.map {
            [
                "url": $0.url,
                "label": $0.label,
                "hasKey": ClientRemoteKeyStore.hasKey(url: $0.url),
            ]
        }
        let initPayload: [String: Any] = [
            "mode": workingConfig.mode == "remote" ? "remote" : "local",
            "remoteUrl": workingConfig.remoteUrl,
            "remoteLabel": workingConfig.remoteLabel,
            "hasSavedKey": ClientRemoteKeyStore.hasKey(url: workingConfig.remoteUrl),
            "recentRemotes": recentPayload,
        ]
        let initJson = jsonLiteral(initPayload)

        return """
        <!doctype html>
        <html lang="ko">
        <head>
        <meta charset="utf-8">
        <style>
          \(PaperdanaBrandAssets.outfitFontCSS)
          :root {
            color-scheme: \(p.isDark ? "dark" : "light");
            --bg: \(p.bg);
            --surface: \(p.surface);
            --card-bg: \(p.cardBg);
            --input-bg: \(p.inputBg);
            --border: \(p.border);
            --border-strong: \(p.borderStrong);
            --text-bright: \(p.textBright);
            --text: \(p.textMain);
            --text-muted: \(p.textMuted);
            --accent: \(p.accent);
            --accent-hover: \(p.accentHover);
            --accent-soft: \(p.accentSoft);
            --accent-text: \(p.accentText);
            --danger: \(p.danger);
            --danger-bg: \(p.dangerBg);
            --grad-start: \(p.gradStart);
            --grad-end: \(p.gradEnd);
          }
          * { box-sizing: border-box; }
          html, body {
            margin: 0; padding: 0;
            background: var(--surface);
            color: var(--text);
            font-family: 'Outfit', -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard GOV", "Pretendard", sans-serif;
            font-size: 13px;
            line-height: 1.45;
            -webkit-font-smoothing: antialiased;
            user-select: none;
          }
          .shell {
            padding: 22px 24px 20px;
          }
          .header {
            display: flex;
            flex-direction: column;
            align-items: center;
            text-align: center;
            padding-bottom: 14px;
            margin-bottom: 16px;
            border-bottom: 1px solid var(--border);
          }
          .brand-row {
            display: inline-flex;
            align-items: center;
            gap: 9px;
          }
          .brand-icon {
            width: 26px;
            height: 26px;
            display: block;
            flex-shrink: 0;
          }
          .brand-title {
            font-family: 'Outfit', -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
            font-size: 20px;
            font-weight: 700;
            letter-spacing: -0.5px;
            line-height: 1.2;
            background: linear-gradient(135deg, var(--grad-start), var(--grad-end));
            -webkit-background-clip: text;
            background-clip: text;
            -webkit-text-fill-color: transparent;
          }
          .subtitle {
            margin-top: 4px;
            font-size: 12px;
            color: var(--text-muted);
          }
          .mode-group {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
            margin-bottom: 14px;
          }
          .mode-card {
            appearance: none;
            display: flex;
            align-items: flex-start;
            gap: 9px;
            padding: 10px 12px;
            border-radius: 9px;
            border: 1px solid var(--border);
            background: var(--card-bg);
            color: var(--text);
            text-align: left;
            cursor: pointer;
            transition: border-color 0.14s ease, background-color 0.14s ease, box-shadow 0.14s ease;
          }
          .mode-card:hover {
            border-color: var(--border-strong);
          }
          .mode-card.is-active {
            border-color: var(--accent);
            background: var(--accent-soft);
            box-shadow: 0 0 0 1px var(--accent);
          }
          .radio-dot {
            width: 15px;
            height: 15px;
            margin-top: 2px;
            border-radius: 50%;
            border: 1.5px solid var(--border-strong);
            flex-shrink: 0;
            position: relative;
            background: var(--input-bg);
          }
          .mode-card.is-active .radio-dot {
            border-color: var(--accent);
          }
          .mode-card.is-active .radio-dot::after {
            content: "";
            position: absolute;
            inset: 3px;
            border-radius: 50%;
            background: var(--accent);
          }
          .mode-meta {
            min-width: 0;
          }
          .mode-title {
            font-size: 12.5px;
            font-weight: 600;
            color: var(--text-bright);
          }
          .mode-desc {
            margin-top: 2px;
            font-size: 11px;
            color: var(--text-muted);
          }
          .fields {
            display: flex;
            flex-direction: column;
            gap: 11px;
            transition: opacity 0.15s ease;
          }
          .fields.is-disabled {
            opacity: 0.48;
          }
          .field-label {
            display: block;
            font-size: 12px;
            font-weight: 600;
            color: var(--text-bright);
            margin-bottom: 5px;
          }
          .field-input,
          .field-select {
            width: 100%;
            height: 36px;
            padding: 0 11px;
            border-radius: 8px;
            border: 1px solid var(--border);
            background: var(--input-bg);
            color: var(--text-bright);
            font: inherit;
            font-size: 12.5px;
            outline: none;
            transition: border-color 0.14s ease, box-shadow 0.14s ease;
            user-select: text;
          }
          .field-input:focus,
          .field-select:focus {
            border-color: var(--accent);
            box-shadow: 0 0 0 2px var(--accent-soft);
          }
          .field-input:disabled,
          .field-select:disabled {
            cursor: default;
          }
          .error-banner {
            margin-top: 12px;
            padding: 8px 11px;
            border-radius: 8px;
            background: var(--danger-bg);
            color: var(--danger);
            font-size: 12px;
            line-height: 1.4;
            word-break: break-word;
          }
          .error-banner[hidden] {
            display: none;
          }
          .footer {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
            margin-top: 16px;
            padding-top: 14px;
            border-top: 1px solid var(--border);
          }
          .btn {
            height: 34px;
            padding: 0 15px;
            border-radius: 8px;
            font: inherit;
            font-size: 12.5px;
            font-weight: 600;
            cursor: pointer;
            border: 1px solid var(--border-strong);
            background: var(--card-bg);
            color: var(--text-bright);
            transition: background-color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
          }
          .btn:hover:not(:disabled) {
            border-color: var(--accent);
          }
          .btn-primary {
            border-color: transparent;
            background: var(--accent);
            color: var(--accent-text);
            min-width: 124px;
          }
          .btn-primary:hover:not(:disabled) {
            background: var(--accent-hover);
            border-color: transparent;
          }
          .btn:disabled {
            opacity: 0.6;
            cursor: default;
          }
          .key-input-row {
            display: flex;
            align-items: center;
            gap: 6px;
          }
          .key-input-row .field-input {
            flex: 1 1 auto;
            min-width: 0;
          }
          .btn-inline {
            height: 34px;
            padding: 0 10px;
            border-radius: 8px;
            font: inherit;
            font-size: 11.5px;
            font-weight: 600;
            cursor: pointer;
            border: 1px solid var(--border-strong);
            background: var(--card-bg);
            color: var(--text-bright);
            white-space: nowrap;
            flex-shrink: 0;
          }
          .btn-inline:hover:not(:disabled) {
            border-color: var(--accent);
          }
          .btn-inline:disabled {
            opacity: 0.45;
            cursor: default;
          }
          .recent-list {
            display: flex;
            flex-direction: column;
            gap: 5px;
            max-height: 118px;
            overflow-y: auto;
          }
          .recent-item {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 5px 8px;
            border-radius: 8px;
            border: 1px solid var(--border);
            background: var(--card-bg);
          }
          .recent-pick-btn {
            flex: 1 1 auto;
            min-width: 0;
            border: none;
            background: transparent;
            color: var(--text-bright);
            font: inherit;
            font-size: 12px;
            text-align: left;
            cursor: pointer;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            padding: 2px 0;
          }
          .recent-pick-btn:hover {
            color: var(--accent);
          }
          .recent-del-btn {
            width: 22px;
            height: 22px;
            border: none;
            border-radius: 6px;
            background: transparent;
            color: var(--text-dim);
            font-size: 14px;
            line-height: 1;
            cursor: pointer;
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
          }
          .recent-del-btn:hover {
            background: var(--border);
            color: var(--text-bright);
          }
        </style>
        </head>
        <body>
          <form class="shell" id="connectForm" novalidate>
            <div class="header">
              <div class="brand-row">
                \(PaperdanaBrandAssets.brandEmblemSVG(gradId: "pdDlgGrad", palette: p))
                <span class="brand-title">Paperdana</span>
              </div>
              <div class="subtitle">서버 연결 설정</div>
            </div>

            <div class="mode-group" role="radiogroup" aria-label="연결 방식">
              <button type="button" class="mode-card" id="cardLocal" role="radio" aria-checked="false">
                <span class="radio-dot" aria-hidden="true"></span>
                <span class="mode-meta">
                  <div class="mode-title">내 Mac 로컬 서재</div>
                  <div class="mode-desc">이 Mac 서재 바로 열기</div>
                </span>
              </button>
              <button type="button" class="mode-card" id="cardRemote" role="radio" aria-checked="false">
                <span class="radio-dot" aria-hidden="true"></span>
                <span class="mode-meta">
                  <div class="mode-title">원격 서버 접속</div>
                  <div class="mode-desc">다른 PC · NAS · 도메인</div>
                </span>
              </button>
            </div>

            <div class="fields" id="remoteFields">
              <div>
                <label class="field-label" for="urlInput">서버 주소</label>
                <input class="field-input" id="urlInput" type="url" autocomplete="off" spellcheck="false" placeholder="https://paperdana.example.org 또는 http://192.168.0.10:8282">
              </div>
              <div>
                <label class="field-label" for="aliasInput">서버 별칭 (선택)</label>
                <input class="field-input" id="aliasInput" type="text" autocomplete="off" placeholder="예: 연구실 PC">
              </div>
              <div>
                <label class="field-label" for="keyInput">접속 키 (선택)</label>
                <div class="key-input-row">
                  <input class="field-input" id="keyInput" type="password" autocomplete="off" spellcheck="false" placeholder="미입력 시 접속 후 직접 입력">
                  <button type="button" class="btn-inline" id="btnToggleKey">표시</button>
                  <button type="button" class="btn-inline" id="btnClearKey" disabled>지우기</button>
                </div>
              </div>
              <div id="recentWrap" hidden>
                <label class="field-label">최근 기록</label>
                <div class="recent-list" id="recentList"></div>
              </div>
            </div>

            <div class="error-banner" id="errorBox" hidden></div>

            <div class="footer">
              <button type="button" class="btn" id="btnCancel">취소</button>
              <button type="submit" class="btn btn-primary" id="btnApply">적용 및 연결</button>
            </div>
          </form>

          <script>
            (function() {
              var init = \(initJson);
              var mode = init.mode === 'remote' ? 'remote' : 'local';
              var busy = false;

              var cardLocal = document.getElementById('cardLocal');
              var cardRemote = document.getElementById('cardRemote');
              var remoteFields = document.getElementById('remoteFields');
              var urlInput = document.getElementById('urlInput');
              var aliasInput = document.getElementById('aliasInput');
              var keyInput = document.getElementById('keyInput');
              var btnToggleKey = document.getElementById('btnToggleKey');
              var btnClearKey = document.getElementById('btnClearKey');
              var recentWrap = document.getElementById('recentWrap');
              var recentList = document.getElementById('recentList');
              var errorBox = document.getElementById('errorBox');
              var btnCancel = document.getElementById('btnCancel');
              var btnApply = document.getElementById('btnApply');
              var form = document.getElementById('connectForm');
              var hasSavedKey = Boolean(init.hasSavedKey);
              var clearKeyRequested = false;

              function post(msg) {
                try { window.webkit.messageHandlers.\(Self.kHandlerName).postMessage(msg); } catch (_) {}
              }

              function syncKeyControls() {
                var remoteOn = mode === 'remote';
                keyInput.disabled = busy || !remoteOn;
                btnToggleKey.disabled = busy || !remoteOn;
                btnClearKey.disabled = busy || !remoteOn || (!hasSavedKey && !keyInput.value);
                if (clearKeyRequested) {
                  keyInput.placeholder = '저장된 접속 키가 삭제됩니다';
                } else {
                  keyInput.placeholder = hasSavedKey ? '저장된 접속 키 있음 (변경 시 입력)' : '미입력 시 접속 후 직접 입력';
                }
              }

              function reportHeight() {
                requestAnimationFrame(function() {
                  var h = Math.ceil(document.getElementById('connectForm').getBoundingClientRect().height);
                  if (h > 200) post({ type: 'resize', height: h });
                });
              }

              function setError(msg) {
                var clean = String(msg || '').trim();
                errorBox.textContent = clean;
                errorBox.hidden = !clean;
                reportHeight();
              }

              function setBusy(nextBusy) {
                busy = Boolean(nextBusy);
                btnApply.disabled = busy;
                btnCancel.disabled = busy;
                urlInput.disabled = busy || (mode !== 'remote');
                aliasInput.disabled = busy || (mode !== 'remote');
                syncKeyControls();
                btnApply.textContent = busy
                  ? '서버 확인 중...'
                  : (mode === 'remote' ? '적용 및 연결' : '로컬 서재로 전환');
              }

              function applyMode(nextMode, focusUrl) {
                mode = nextMode === 'remote' ? 'remote' : 'local';
                var remoteOn = mode === 'remote';
                cardLocal.classList.toggle('is-active', !remoteOn);
                cardLocal.setAttribute('aria-checked', String(!remoteOn));
                cardRemote.classList.toggle('is-active', remoteOn);
                cardRemote.setAttribute('aria-checked', String(remoteOn));
                remoteFields.classList.toggle('is-disabled', !remoteOn);
                urlInput.disabled = busy || !remoteOn;
                aliasInput.disabled = busy || !remoteOn;
                syncKeyControls();
                if (!busy) {
                  btnApply.textContent = remoteOn ? '적용 및 연결' : '로컬 서재로 전환';
                }
                setError('');
                if (remoteOn && focusUrl) {
                  setTimeout(function() { urlInput.focus(); urlInput.select(); }, 20);
                }
              }

              urlInput.value = init.remoteUrl || '';
              aliasInput.value = init.remoteLabel || '';

              var recents = Array.isArray(init.recentRemotes) ? init.recentRemotes : [];
              function renderRecents() {
                recentList.innerHTML = '';
                if (!recents.length) {
                  recentWrap.hidden = true;
                  reportHeight();
                  return;
                }
                recentWrap.hidden = false;
                recents.forEach(function(item) {
                  var row = document.createElement('div');
                  row.className = 'recent-item';
                  var pickBtn = document.createElement('button');
                  pickBtn.type = 'button';
                  pickBtn.className = 'recent-pick-btn';
                  pickBtn.textContent = item.label ? (item.label + ' (' + item.url + ')') : item.url;
                  pickBtn.addEventListener('click', function() {
                    if (busy) return;
                    applyMode('remote', false);
                    urlInput.value = item.url || '';
                    aliasInput.value = item.label || '';
                    keyInput.value = '';
                    hasSavedKey = Boolean(item.hasKey);
                    clearKeyRequested = false;
                    syncKeyControls();
                    setError('');
                  });
                  var delBtn = document.createElement('button');
                  delBtn.type = 'button';
                  delBtn.className = 'recent-del-btn';
                  delBtn.setAttribute('aria-label', '최근 서버 삭제');
                  delBtn.textContent = '×';
                  delBtn.addEventListener('click', function(e) {
                    e.stopPropagation();
                    if (busy) return;
                    post({ type: 'delete_recent', url: item.url });
                    function normUrl(u) {
                      var s = String(u || '').trim().toLowerCase();
                      while (s.endsWith('/')) s = s.slice(0, -1);
                      return s;
                    }
                    var cleanDel = normUrl(item.url);
                    recents = recents.filter(function(r) {
                      return normUrl(r.url) !== cleanDel;
                    });
                    if (normUrl(urlInput.value) === cleanDel) {
                      urlInput.value = '';
                      aliasInput.value = '';
                      keyInput.value = '';
                      hasSavedKey = false;
                      clearKeyRequested = false;
                      syncKeyControls();
                    }
                    renderRecents();
                  });
                  row.appendChild(pickBtn);
                  row.appendChild(delBtn);
                  recentList.appendChild(row);
                });
                reportHeight();
              }
              renderRecents();

              btnToggleKey.addEventListener('click', function() {
                if (keyInput.type === 'password') {
                  keyInput.type = 'text';
                  btnToggleKey.textContent = '숨김';
                } else {
                  keyInput.type = 'password';
                  btnToggleKey.textContent = '표시';
                }
              });

              btnClearKey.addEventListener('click', function() {
                keyInput.value = '';
                hasSavedKey = false;
                clearKeyRequested = true;
                syncKeyControls();
              });

              keyInput.addEventListener('input', function() {
                if (keyInput.value) clearKeyRequested = false;
                syncKeyControls();
              });

              cardLocal.addEventListener('click', function() { if (!busy) applyMode('local', false); });
              cardRemote.addEventListener('click', function() { if (!busy) applyMode('remote', true); });
              btnCancel.addEventListener('click', function() { if (!busy) post({ type: 'cancel' }); });

              form.addEventListener('submit', function(e) {
                e.preventDefault();
                if (busy) return;
                setError('');
                post({
                  type: 'submit',
                  mode: mode,
                  url: urlInput.value,
                  label: aliasInput.value,
                  accessKey: keyInput.value,
                  clearKey: clearKeyRequested
                });
              });

              window.addEventListener('keydown', function(e) {
                if (e.key === 'Escape' && !busy) {
                  e.preventDefault();
                  post({ type: 'cancel' });
                }
              }, true);

              window.__pdConnectUI = {
                setError: function(msg) {
                  setError(msg);
                  if (mode === 'remote') urlInput.focus();
                },
                setBusy: setBusy,
                focusInitial: function() {
                  if (mode === 'remote') urlInput.focus();
                  else cardLocal.focus();
                }
              };

              applyMode(mode, false);
              reportHeight();
            })();
          </script>
        </body>
        </html>
        """
    }

    func focusInitialField() {
        guard let win = window, let wv = webView else { return }
        win.makeFirstResponder(wv)
        wv.evaluateJavaScript("window.__pdConnectUI && window.__pdConnectUI.focusInitial();", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        focusInitialField()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.kHandlerName,
              let dict = message.body as? [String: Any],
              let msgType = dict["type"] as? String else {
            return
        }

        switch msgType {
        case "resize":
            if let rawH = dict["height"] as? Double, let win = window {
                let targetH = max(380, min(680, CGFloat(ceil(rawH))))
                let currentH = win.contentRect(forFrameRect: win.frame).height
                if abs(targetH - currentH) >= 3 {
                    win.setContentSize(NSSize(width: 452, height: targetH))
                }
            }
        case "delete_recent":
            if let delUrl = dict["url"] as? String, !delUrl.isEmpty {
                let updated = ClientTargetStore.removeRecentRemote(hostConfigDir: hostConfigDir, url: delUrl)
                workingConfig.recentRemotes = updated.recentRemotes
            }
        case "cancel":
            guard !isProbing else { return }
            finish(with: nil)
        case "submit":
            handleSubmit(dict)
        default:
            break
        }
    }

    private func showSheetAlert(_ alert: NSAlert, completion: @escaping (NSApplication.ModalResponse) -> Void) {
        if let win = window {
            alert.beginSheetModal(for: win, completionHandler: completion)
        } else {
            completion(alert.runModal())
        }
    }

    private func handleSubmit(_ dict: [String: Any]) {
        guard !isProbing else { return }
        let mode = (dict["mode"] as? String) ?? "local"
        if mode != "remote" {
            var next = workingConfig
            next.mode = "local"
            finish(with: next)
            return
        }

        let rawUrl = (dict["url"] as? String) ?? ""
        let rawLabel = (dict["label"] as? String) ?? ""
        let rawAccessKey = ((dict["accessKey"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let clearKey = (dict["clearKey"] as? Bool) ?? false
        let norm = ClientTargetStore.tryNormalizeRemoteUrl(rawUrl)
        if let err = norm.error {
            webView?.evaluateJavaScript("window.__pdConnectUI && window.__pdConnectUI.setError(\(jsonLiteral(err)));", completionHandler: nil)
            return
        }

        let startProbe = { [weak self] in
            guard let self = self, !self.finished else { return }
            self.isProbing = true
            self.webView?.evaluateJavaScript("window.__pdConnectUI && window.__pdConnectUI.setBusy(true);", completionHandler: nil)

            RemoteServerVerifier.probePaperdanaServer(norm.normalized) { [weak self] probe in
                DispatchQueue.main.async {
                    guard let self = self, !self.finished else { return }
                    self.isProbing = false
                    self.webView?.evaluateJavaScript("window.__pdConnectUI && window.__pdConnectUI.setBusy(false);", completionHandler: nil)

                    switch probe.kind {
                    case .notPaperdanaServer, .hostNotAllowed:
                        self.webView?.evaluateJavaScript("window.__pdConnectUI && window.__pdConnectUI.setError(\(self.jsonLiteral(probe.message)));", completionHandler: nil)
                    case .unreachable:
                        let alert = NSAlert()
                        alert.alertStyle = .informational
                        alert.messageText = "Paperdana 서버 확인"
                        alert.informativeText = "입력한 서버에 지금 연결할 수 없습니다. (꺼져 있거나 네트워크 오류)\n그래도 이 주소를 저장하고 연결을 시도할까요?"
                        alert.addButton(withTitle: "연결 시도")
                        alert.addButton(withTitle: "취소")
                        self.showSheetAlert(alert) { resp in
                            guard resp == .alertFirstButtonReturn else {
                                self.focusInitialField()
                                return
                            }
                            var next = self.workingConfig
                            next.mode = "remote"
                            next.remoteUrl = norm.normalized
                            next.remoteLabel = rawLabel.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !rawAccessKey.isEmpty {
                                ClientRemoteKeyStore.saveKey(url: norm.normalized, key: rawAccessKey)
                            } else if clearKey {
                                ClientRemoteKeyStore.deleteKey(url: norm.normalized)
                            }
                            self.finish(with: next)
                        }
                    case .verifiedPaperdana, .authGate:
                        var next = self.workingConfig
                        next.mode = "remote"
                        next.remoteUrl = norm.normalized
                        next.remoteLabel = rawLabel.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !rawAccessKey.isEmpty {
                            ClientRemoteKeyStore.saveKey(url: norm.normalized, key: rawAccessKey)
                        } else if clearKey {
                            ClientRemoteKeyStore.deleteKey(url: norm.normalized)
                        }
                        self.finish(with: next)
                    }
                }
            }
        }

        if norm.needsPlainHttpConfirm {
            // NAT-06: macOS ATS(NSAllowsLocalNetworking=true)는 공인 IP/도메인 평문 HTTP 연결을 차단하므로 UI에서도 일관되게 안내·차단한다.
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "HTTPS 연결 필요"
            alert.informativeText = "외부 인터넷 주소는 macOS 보안 정책(ATS)에 따라 암호화되지 않은 HTTP로 연결할 수 없습니다.\nhttps:// 주소(또는 Cloudflare 터널 · Tailscale 주소)를 입력해 주세요."
            alert.addButton(withTitle: "확인")
            showSheetAlert(alert) { _ in
                self.focusInitialField()
            }
        } else {
            startProbe()
        }
    }

    func windowWillClose(_ notification: Notification) {
        if !finished {
            finish(with: nil)
        }
    }

    private func finish(with result: ClientTargetConfig?) {
        guard !finished else { return }
        finished = true
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.kHandlerName)
        if let win = window {
            if let sheetParent = win.sheetParent {
                sheetParent.endSheet(win)
            } else {
                win.orderOut(nil)
            }
        }
        onCompleted(result)
    }
}

// MARK: - Child Popup Window Controller

final class ChildWebWindowController: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let window: NSWindow
    let webView: WKWebView
    private weak var appDelegate: AppDelegate?

    init(
        configuration: WKWebViewConfiguration,
        initialRequest: URLRequest?,
        frame: NSRect,
        appDelegate: AppDelegate
    ) {
        self.appDelegate = appDelegate

        let win = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "Paperdana"
        win.minSize = NSSize(width: 720, height: 520)
        win.isReleasedWhenClosed = false

        let wv = WKWebView(frame: .zero, configuration: configuration)
        wv.autoresizingMask = [.width, .height]
        wv.allowsBackForwardNavigationGestures = true
        win.contentView = wv

        self.window = win
        self.webView = wv
        super.init()

        win.delegate = self
        wv.navigationDelegate = self
        wv.uiDelegate = self

        if let req = initialRequest {
            wv.load(req)
        }
    }

    func show() {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func windowWillClose(_ notification: Notification) {
        appDelegate?.removeChildWindow(self)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let title = webView.title, !title.isEmpty {
            window.title = title
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow, preferences)
            return
        }
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download, preferences)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme != "http" && scheme != "https" && scheme != "about" && scheme != "blob" && scheme != "data" {
            if scheme == "mailto" {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel, preferences)
            return
        }
        if appDelegate?.isExternalWebURL(url) == true {
            if navigationAction.navigationType == .linkActivated {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel, preferences)
            return
        }
        decisionHandler(.allow, preferences)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if let httpResp = navigationResponse.response as? HTTPURLResponse,
           let disp = httpResp.value(forHTTPHeaderField: "Content-Disposition"),
           disp.lowercased().contains("attachment") {
            decisionHandler(.download)
            return
        }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        if let app = appDelegate {
            app.promptDownloadDestination(suggestedFilename: suggestedFilename, parentWindow: window, completionHandler: completionHandler)
        } else {
            completionHandler(nil)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        appDelegate?.showDownloadErrorAlert(error, parentWindow: window)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        return appDelegate?.handleCreateWebView(configuration: configuration, navigationAction: navigationAction, windowFeatures: windowFeatures)
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        if let app = appDelegate {
            app.presentFileOpenPanel(parameters: parameters, parentWindow: window, completionHandler: completionHandler)
        } else {
            completionHandler(nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        if let app = appDelegate {
            app.presentJSAlert(message: message, parentWindow: window, completionHandler: completionHandler)
        } else {
            completionHandler()
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        if let app = appDelegate {
            app.presentJSConfirm(message: message, parentWindow: window, completionHandler: completionHandler)
        } else {
            completionHandler(false)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        if let app = appDelegate {
            app.presentJSPrompt(prompt: prompt, defaultText: defaultText, parentWindow: window, completionHandler: completionHandler)
        } else {
            completionHandler(nil)
        }
    }
}

// MARK: - Main Application Delegate

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    private var mainWindow: NSWindow?
    private var mainWebView: WKWebView?
    private var statusItem: NSStatusItem?
    private var statusAddressMenuItem: NSMenuItem?
    private var statusSwitchLocalMenuItem: NSMenuItem?
    private var statusOpenFolderMenuItem: NSMenuItem?
    private var statusRestartMenuItem: NSMenuItem?
    private var childControllers: [ChildWebWindowController] = []
    private var connectController: ConnectionTargetWindowController?

    private var uiInitialized = false
    private var hasShownMainWindowOnce = false
    private var pendingInitialLocalShow = false
    private var pendingRevealAfterPageFinish = false
    private var revealFallbackWorkItem: DispatchWorkItem?
    private var backendStartupTriggered = false
    private var backendProcess: Process?
    private var logFileHandle: FileHandle?
    private var activePort: Int = kDefaultPort
    private var serverReady = false
    private var isRemoteMode = false
    private var remoteTargetUrl = ""
    private var remoteTargetLabel = ""
    private var remoteBaseURL: URL?
    private var verifiedRemoteOrigin = ""
    private var inAuthGateFlow = false
    private var remoteVerifyNonce = ""
    private var remoteVerifyTimer: DispatchWorkItem?
    private var showingInternalErrorPage = false
    private var errorPageNonce = ""
    private var currentThemeMode = "light"
    private var currentThemeStyle = "dana"
    private var isTerminating = false
    private var isRestartingServer = false
    private var backendGeneration: Int = 0
    private var intentionallyStoppedProcessIds: Set<ObjectIdentifier> = []
    private var unexpectedExitTimestamps: [Date] = []

    private lazy var appSupportDir: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        return base.appendingPathComponent("Paperdana", isDirectory: true)
    }()

    private lazy var hostConfigDir: URL = {
        if let env = ProcessInfo.processInfo.environment["PAPERDANA_HOST_CONFIG_DIR"], !env.isEmpty {
            return URL(fileURLWithPath: env, isDirectory: true)
        }
        return appSupportDir.appendingPathComponent("host_config", isDirectory: true)
    }()

    private var portFileURL: URL {
        hostConfigDir.appendingPathComponent("paperdana.port")
    }

    private var pidFileURL: URL {
        hostConfigDir.appendingPathComponent("paperdana.pid")
    }

    private var launcherLogURL: URL {
        hostConfigDir.appendingPathComponent("paperdana_launcher.log")
    }

    private var appVersionString: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.0.0"
    }

    // MARK: - Lifecycle

    func applicationWillFinishLaunching(_ notification: Notification) {
        if terminateIfAlreadyRunning() {
            return
        }
        ensureUIInitialized()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if terminateIfAlreadyRunning() {
            return
        }
        ensureUIInitialized()
        if isRemoteMode {
            showMainWindow()
        } else {
            // 방식 A: 로컬 백엔드 기동 완료 및 첫 화면 렌더링 후 창을 표시 (Windows와 동일)
            pendingInitialLocalShow = true
        }
        startBackendIfNeeded()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        ensureUIInitialized()
        startBackendIfNeeded()
        if isRemoteMode || serverReady || hasShownMainWindowOnce {
            showMainWindow()
        } else {
            // 앱 기동 직후 macOS가 보내는 초기 reopen 이벤트로 로컬 스플래시가 먼저 뜨지 않도록 대기
            pendingInitialLocalShow = true
        }
        return true
    }

    private func loadInitialTargetState() {
        let cfg = ClientTargetStore.load(hostConfigDir: hostConfigDir)
        if cfg.mode == "remote" && !cfg.remoteUrl.isEmpty {
            let norm = ClientTargetStore.tryNormalizeRemoteUrl(cfg.remoteUrl)
            if norm.error == nil, let base = URL(string: norm.normalized) {
                isRemoteMode = true
                remoteTargetUrl = norm.normalized
                remoteTargetLabel = cfg.remoteLabel
                remoteBaseURL = base
                return
            }
        }
        isRemoteMode = false
        remoteTargetUrl = ""
        remoteTargetLabel = ""
        remoteBaseURL = nil
    }

    private func currentRemoteSummary() -> String {
        if !remoteTargetLabel.isEmpty {
            return remoteTargetLabel
        }
        if let host = remoteBaseURL?.host, !host.isEmpty {
            return host
        }
        return "원격 서버"
    }

    private func loadInitialThemeState() {
        let bestAppearance = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])
        var mode = (bestAppearance == .darkAqua) ? "dark" : "light"
        var style = "dana"

        let prefsUrl = hostConfigDir.appendingPathComponent("host_display_prefs.json")
        if let data = try? Data(contentsOf: prefsUrl),
           let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let prefs = root["prefs"] as? [String: Any] {
            if let rawTheme = prefs["paperdana_theme"] as? String {
                let t = rawTheme.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if t == "dark" || t == "light" { mode = t }
            }
            if let scopedStyle = prefs["paperdana_theme_style_\(mode)"] as? String,
               !scopedStyle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                style = scopedStyle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            } else if let globalStyle = prefs["paperdana_theme_style"] as? String,
                      !globalStyle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                style = globalStyle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            }
        }
        currentThemeMode = mode
        currentThemeStyle = style
    }

    private func ensureUIInitialized() {
        if uiInitialized && mainWindow != nil && mainWebView != nil {
            return
        }
        uiInitialized = true

        do {
            try FileManager.default.createDirectory(at: hostConfigDir, withIntermediateDirectories: true)
        } catch {
            NSLog("[Paperdana] Failed to create host_config dir: %@", error.localizedDescription)
        }

        loadInitialThemeState()
        loadInitialTargetState()
        setupApplicationMenu()
        setupStatusBar()
        setupMainWindow()
        syncConnectionModeUI()
        if isRemoteMode {
            loadSplashHTML(subtitle: "\(currentRemoteSummary())에 연결하는 중...")
        }
    }

    private func startBackendIfNeeded() {
        guard !backendStartupTriggered, !isTerminating else { return }
        backendStartupTriggered = true
        if isRemoteMode {
            connectToRemoteTarget()
        } else {
            startOrAttachBackendServer()
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        isTerminating = true
        stopBackendServer(waitSeconds: 4.0)
        return .terminateNow
    }

    func applicationWillTerminate(_ notification: Notification) {
        isTerminating = true
        stopBackendServer(waitSeconds: 2.0)
    }

    private var serverConfigURL: URL {
        hostConfigDir.appendingPathComponent("server_config.json")
    }

    private func readCloseBehavior() -> String {
        guard let data = try? Data(contentsOf: serverConfigURL),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let raw = json["close_behavior"] as? String else {
            // macOS 관례 기본값: 트레이(메뉴바) 상주
            return "tray"
        }
        let lowered = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (lowered == "exit" || lowered == "tray") ? lowered : "tray"
    }

    private func queryActiveBackgroundTasks() -> [String] {
        guard serverReady, let url = URL(string: "http://127.0.0.1:\(activePort)/api/system/active-tasks") else {
            return []
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 0.6

        let sem = DispatchSemaphore(value: 0)
        var labels: [String] = []
        let task = URLSession.shared.dataTask(with: req) { data, response, _ in
            defer { sem.signal() }
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let data = data,
                  let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let hasActive = root["has_active_tasks"] as? Bool, hasActive else {
                return
            }
            if let items = root["tasks"] as? [[String: Any]] {
                for item in items {
                    if let lbl = item["label"] as? String, !lbl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        labels.append(lbl.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                }
            }
            if labels.isEmpty {
                labels.append("백그라운드 작업")
            }
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 0.65)
        return labels
    }

    func windowDidBecomeKey(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        notifyWindowStateToWeb()
    }

    func windowDidResignKey(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        notifyWindowStateToWeb()
    }

    func windowDidResize(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        notifyWindowStateToWeb()
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        notifyWindowStateToWeb()
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        guard (notification.object as? NSWindow) === mainWindow else { return }
        notifyWindowStateToWeb()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard let win = mainWindow, sender === win, !isTerminating else {
            return true
        }
        let behavior = readCloseBehavior()
        if behavior == "exit" {
            let activeTasks = queryActiveBackgroundTasks()
            if !activeTasks.isEmpty {
                let alert = NSAlert()
                alert.alertStyle = .warning
                alert.messageText = "진행 중인 작업이 있습니다"
                let shown = activeTasks.prefix(4).map { "• \($0)" }.joined(separator: "\n")
                let extra = activeTasks.count > 4 ? "\n• 외 \(activeTasks.count - 4)건" : ""
                alert.informativeText = "앱을 완전히 종료하면 진행 중인 작업이 중단됩니다.\n\n\(shown)\(extra)"
                alert.addButton(withTitle: "트레이로 숨기기")
                alert.addButton(withTitle: "강제 종료")
                alert.addButton(withTitle: "취소")
                let resp = alert.runModal()
                if resp == .alertThirdButtonReturn {
                    return false
                }
                if resp == .alertFirstButtonReturn {
                    sender.orderOut(nil)
                    return false
                }
            }
            DispatchQueue.main.async {
                NSApp.terminate(nil)
            }
            return true
        }
        // 기본값("tray"): 창을 닫아도 백그라운드 서버와 메뉴바 아이콘을 유지한다.
        // 완전 종료는 Cmd+Q 또는 메뉴바의 "Paperdana 종료"를 사용한다.
        sender.orderOut(nil)
        return false
    }

    private func terminateIfAlreadyRunning() -> Bool {
        guard let bundleId = Bundle.main.bundleIdentifier, !bundleId.isEmpty else { return false }
        let myPid = ProcessInfo.processInfo.processIdentifier
        let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
            .filter { $0.processIdentifier != myPid && !$0.isTerminated }
        if let existing = others.first {
            existing.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
            isTerminating = true
            NSApp.terminate(nil)
            exit(0)
        }
        return false
    }

    // MARK: - UI & Menu Setup

    private func setupApplicationMenu() {
        let mainMenu = NSMenu()

        // App Menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Paperdana 정보", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Paperdana 가리기", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthersItem = NSMenuItem(title: "기타 가리기", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthersItem.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(hideOthersItem)
        appMenu.addItem(withTitle: "모두 보기", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Paperdana 종료", action: #selector(quitAppAction), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // File Menu
        let fileMenuItem = NSMenuItem()
        let fileMenu = NSMenu(title: "파일")
        let connectMenuItem = NSMenuItem(title: "원격 서버 연결 설정...", action: #selector(openConnectionTargetAction), keyEquivalent: "L")
        connectMenuItem.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(connectMenuItem)
        fileMenu.addItem(NSMenuItem.separator())
        fileMenu.addItem(withTitle: "창 닫기", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileMenuItem.submenu = fileMenu
        mainMenu.addItem(fileMenuItem)

        // Edit Menu (WKWebView에서 Cmd+C/V/X/A/Z 동작을 위해 필수)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "편집")
        editMenu.addItem(withTitle: "실행 취소", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = NSMenuItem(title: "다시 실행", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(redoItem)
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "오려두기", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "복사", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "붙여넣기", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "전체 선택", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // View Menu
        let viewMenuItem = NSMenuItem()
        let viewMenu = NSMenu(title: "보기")
        viewMenu.addItem(withTitle: "새로 고침", action: #selector(reloadWebViewAction), keyEquivalent: "r")
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(withTitle: "확대", action: #selector(zoomInAction), keyEquivalent: "=")
        viewMenu.addItem(withTitle: "축소", action: #selector(zoomOutAction), keyEquivalent: "-")
        viewMenu.addItem(withTitle: "실제 크기", action: #selector(resetZoomAction), keyEquivalent: "0")
        viewMenuItem.submenu = viewMenu
        mainMenu.addItem(viewMenuItem)

        // Window Menu
        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "윈도우")
        windowMenu.addItem(withTitle: "최소화", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "확대/축소", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenu.addItem(NSMenuItem.separator())
        windowMenu.addItem(withTitle: "Paperdana 창 열기", action: #selector(showMainWindowAction), keyEquivalent: "")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = windowMenu
    }

    private func setupStatusBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = item.button {
            let iconURL = Bundle.main.url(forResource: "Paperdana", withExtension: "icns")
            let loadedIcon = iconURL.flatMap { NSImage(contentsOf: $0) } ?? NSApp.applicationIconImage
            if let icon = loadedIcon?.copy() as? NSImage {
                icon.size = NSSize(width: 18, height: 18)
                button.image = icon
            } else {
                button.title = "P"
            }
            button.toolTip = "Paperdana v\(appVersionString)"
        }

        let menu = NSMenu()
        let headerItem = NSMenuItem(title: "Paperdana - v\(appVersionString)", action: nil, keyEquivalent: "")
        headerItem.isEnabled = false
        menu.addItem(headerItem)

        let addrItem = NSMenuItem(title: "서버 준비 중...", action: nil, keyEquivalent: "")
        addrItem.isEnabled = false
        menu.addItem(addrItem)

        let trayConnectItem = NSMenuItem(title: "원격 서버 연결 설정...", action: #selector(openConnectionTargetAction), keyEquivalent: "L")
        trayConnectItem.keyEquivalentModifierMask = [.command, .shift]
        menu.addItem(trayConnectItem)

        let switchLocalItem = NSMenuItem(title: "내 Mac 로컬 서재로 전환", action: #selector(switchToLocalModeAction), keyEquivalent: "")
        switchLocalItem.isHidden = !isRemoteMode
        menu.addItem(switchLocalItem)

        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Paperdana 앱 열기", action: #selector(showMainWindowAction), keyEquivalent: "")
        menu.addItem(withTitle: "웹 브라우저로 열기", action: #selector(openInBrowserAction), keyEquivalent: "")
        let openFolderItem = NSMenuItem(title: "현재 서재 폴더 열기", action: #selector(openLibraryFolderAction), keyEquivalent: "")
        openFolderItem.isHidden = isRemoteMode
        menu.addItem(openFolderItem)
        menu.addItem(NSMenuItem.separator())
        let restartItem = NSMenuItem(title: isRemoteMode ? "원격 연결 새로 고침" : "서버 재시작", action: #selector(restartServerAction), keyEquivalent: "")
        menu.addItem(restartItem)
        menu.addItem(withTitle: "Paperdana 종료", action: #selector(quitAppAction), keyEquivalent: "q")

        item.menu = menu
        statusAddressMenuItem = addrItem
        statusSwitchLocalMenuItem = switchLocalItem
        statusOpenFolderMenuItem = openFolderItem
        statusRestartMenuItem = restartItem
        statusItem = item
    }

    private func syncConnectionModeUI() {
        if isRemoteMode {
            let summary = currentRemoteSummary()
            statusAddressMenuItem?.title = "원격: \(summary)"
            statusSwitchLocalMenuItem?.isHidden = false
            statusOpenFolderMenuItem?.isHidden = true
            statusRestartMenuItem?.title = "원격 연결 새로 고침"
            mainWindow?.title = "Paperdana [\(summary)]"
        } else {
            statusSwitchLocalMenuItem?.isHidden = true
            statusOpenFolderMenuItem?.isHidden = false
            statusRestartMenuItem?.title = "서버 재시작"
            mainWindow?.title = "Paperdana"
        }
    }

    private func measureTrafficLightsTrailingInset(_ win: NSWindow) -> Int {
        if let zoomBtn = win.standardWindowButton(.zoomButton) {
            let rect = zoomBtn.convert(zoomBtn.bounds, to: nil)
            if rect.maxX > 20 && rect.maxX < 180 {
                return max(78, Int(ceil(rect.maxX + 12)))
            }
        }
        return 80
    }

    private func jsonStringLiteral(_ text: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [text], options: []),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else {
            return "\"\""
        }
        return String(arr.dropFirst().dropLast())
    }

    private func makeBridgeUserScript(isChildWindow: Bool, titlebarLeftInset: Int) -> WKUserScript {
        let shellChildDefault = isChildWindow ? "true" : "false"
        let customTitlebarDefault = isChildWindow ? "false" : "true"
        let remoteFlag = isRemoteMode ? "true" : "false"
        let remoteTextLiteral = jsonStringLiteral(isRemoteMode ? currentRemoteSummary() : "")
        let bridgeScriptSource = """
        (function() {
          var isPopup = \(shellChildDefault) || Boolean(window.opener && window.opener !== window);
          var isCustomTitlebar = (\(customTitlebarDefault)) && !isPopup;
          window.__PAPERDANA_DESKTOP_SHELL__ = {
            customTitlebar: isCustomTitlebar,
            isChildWindow: isPopup,
            clipboardBridge: !isPopup,
            nativeShareBridge: !isPopup,
            platform: "darwin",
            titlebarLeftInset: \(titlebarLeftInset),
            isRemote: \(remoteFlag),
            remoteText: \(remoteTextLiteral)
          };
          function applyDarwinTitlebarState(inset, fullscreen) {
            try {
              if (!isCustomTitlebar || window.self !== window.top) return;
              var root = document.documentElement;
              if (!root) return;
              root.setAttribute('data-desktop-platform', 'darwin');
              if (typeof inset === 'number' && inset > 0) {
                root.style.setProperty('--desktop-titlebar-left-inset', Math.round(inset) + 'px');
              }
              if (typeof fullscreen === 'boolean') {
                if (fullscreen) root.setAttribute('data-desktop-fullscreen', 'true');
                else root.removeAttribute('data-desktop-fullscreen');
              }
            } catch (_) {}
          }
          function ensureDarwinTitlebarStyle() {
            try {
              if (!isCustomTitlebar || window.self !== window.top) return;
              applyDarwinTitlebarState(\(titlebarLeftInset), null);
              if (document.getElementById('pd-macos-darwin-titlebar-css')) return;
              var target = document.head || document.documentElement;
              if (!target) return;
              var st = document.createElement('style');
              st.id = 'pd-macos-darwin-titlebar-css';
              st.textContent = [
                'html[data-desktop-titlebar="on"] .desktop-titlebar { padding-left: var(--desktop-titlebar-left-inset, \(titlebarLeftInset)px) !important; padding-right: 10px !important; }',
                'html[data-desktop-titlebar="on"][data-desktop-fullscreen="true"] .desktop-titlebar { padding-left: 8px !important; }',
                'html[data-desktop-titlebar="on"] .desktop-titlebar-controls { display: none !important; }'
              ].join('\\n');
              target.appendChild(st);
            } catch (_) {}
          }
          ensureDarwinTitlebarStyle();
          if (isCustomTitlebar && window.self === window.top && !document.getElementById('pd-macos-darwin-titlebar-css')) {
            document.addEventListener('DOMContentLoaded', ensureDarwinTitlebarStyle, { once: true });
          }
          if (!window.chrome) window.chrome = {};
          if (!window.chrome.webview) {
            var listeners = [];
            window.chrome.webview = {
              postMessage: function(msg) {
                try {
                  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(kBridgeHandlerName)) {
                    window.webkit.messageHandlers.\(kBridgeHandlerName).postMessage(msg);
                  }
                } catch (_) {}
              },
              addEventListener: function(type, fn) {
                if (type === 'message' && typeof fn === 'function') listeners.push(fn);
              },
              removeEventListener: function(type, fn) {
                if (type !== 'message') return;
                listeners = listeners.filter(function(item) { return item !== fn; });
              },
              _dispatchFromNative: function(payload) {
                if (payload && payload.type === 'paperdana:win_state') {
                  applyDarwinTitlebarState(payload.titlebarLeftInset, payload.fullscreen);
                }
                var evt = { data: payload };
                listeners.forEach(function(fn) {
                  try { fn(evt); } catch (_) {}
                });
              }
            };
          }
          if (!window.__PAPERDANA_REMOTE_SHORTCUT_BOUND__) {
            window.__PAPERDANA_REMOTE_SHORTCUT_BOUND__ = true;
            window.addEventListener('keydown', function(e) {
              if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'L' || e.key === 'l')) {
                e.preventDefault();
                try { window.chrome.webview.postMessage({ type: 'paperdana:open_connect' }); } catch (_) {}
              }
            }, true);
          }
        })();
        """
        return WKUserScript(source: bridgeScriptSource, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    private func refreshMainWebViewShellScript() {
        guard let win = mainWindow, let wv = mainWebView else { return }
        let leadingInset = measureTrafficLightsTrailingInset(win)
        let controller = wv.configuration.userContentController
        controller.removeAllUserScripts()
        controller.addUserScript(makeBridgeUserScript(isChildWindow: false, titlebarLeftInset: leadingInset))
    }

    private func buildWebViewConfiguration(isChildWindow: Bool, titlebarLeftInset: Int = 80) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let controller = config.userContentController
        controller.add(self, name: kBridgeHandlerName)
        controller.addUserScript(makeBridgeUserScript(isChildWindow: isChildWindow, titlebarLeftInset: titlebarLeftInset))
        return config
    }

    private func setupMainWindow() {
        let screenRect = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 820)
        let width = min(1320, max(980, screenRect.width * 0.84))
        let height = min(880, max(660, screenRect.height * 0.86))
        let originX = screenRect.midX - width / 2.0
        let originY = screenRect.midY - height / 2.0

        let win = NSWindow(
            contentRect: NSRect(x: originX, y: originY, width: width, height: height),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        win.title = "Paperdana"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.titlebarSeparatorStyle = .none
        win.minSize = NSSize(width: 820, height: 560)
        win.isReleasedWhenClosed = false
        win.setFrameAutosaveName("PaperdanaMainWindow")
        win.delegate = self
        let initPalette = PaperdanaThemePalette.resolve(mode: currentThemeMode, style: currentThemeStyle)
        win.appearance = NSAppearance(named: initPalette.isDark ? .darkAqua : .aqua)
        win.backgroundColor = initPalette.bgColor

        let leadingInset = measureTrafficLightsTrailingInset(win)
        let wvConfig = buildWebViewConfiguration(isChildWindow: false, titlebarLeftInset: leadingInset)
        let wv = PaperdanaMainWebView(frame: .zero, configuration: wvConfig)
        wv.autoresizingMask = [.width, .height]
        wv.allowsBackForwardNavigationGestures = true
        wv.navigationDelegate = self
        wv.uiDelegate = self
        win.contentView = wv

        mainWebView = wv
        mainWindow = win
    }

    // MARK: - Actions

    @objc private func showMainWindowAction() {
        ensureUIInitialized()
        if !isRemoteMode && !serverReady && mainWebView?.url == nil {
            loadSplashHTML(subtitle: "로컬 서버를 시작하는 중...")
        }
        showMainWindow()
    }

    private func cancelInitialRevealFallback() {
        revealFallbackWorkItem?.cancel()
        revealFallbackWorkItem = nil
    }

    private func scheduleInitialRevealFallback() {
        cancelInitialRevealFallback()
        let item = DispatchWorkItem { [weak self] in
            guard let self = self, self.pendingRevealAfterPageFinish, !self.isTerminating else { return }
            self.revealPendingMainWindow()
        }
        revealFallbackWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8, execute: item)
    }

    private func revealPendingMainWindow() {
        cancelInitialRevealFallback()
        pendingRevealAfterPageFinish = false
        showMainWindow()
    }

    private func showMainWindow() {
        ensureUIInitialized()
        cancelInitialRevealFallback()
        pendingInitialLocalShow = false
        pendingRevealAfterPageFinish = false
        hasShownMainWindowOnce = true
        mainWindow?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        notifyWindowStateToWeb()
    }

    @objc private func openInBrowserAction() {
        if isRemoteMode {
            if let url = remoteBaseURL {
                NSWorkspace.shared.open(url)
            }
            return
        }
        guard let url = URL(string: "http://127.0.0.1:\(activePort)") else { return }
        NSWorkspace.shared.open(url)
    }

    @objc private func openLibraryFolderAction() {
        guard !isRemoteMode else { return }
        guard let url = URL(string: "http://127.0.0.1:\(activePort)/api/libraries/open-folder") else {
            openDefaultDocumentsPaperdanaFolder()
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 2.0
        URLSession.shared.dataTask(with: req) { [weak self] _, response, error in
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if error != nil || code >= 400 || code == 0 {
                DispatchQueue.main.async {
                    self?.openDefaultDocumentsPaperdanaFolder()
                }
            }
        }.resume()
    }

    private func openDefaultDocumentsPaperdanaFolder() {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Documents")
        let candidate = docs.appendingPathComponent("Paperdana", isDirectory: true)
        let target = FileManager.default.fileExists(atPath: candidate.path) ? candidate : docs
        NSWorkspace.shared.open(target)
    }

    @objc private func openConnectionTargetAction() {
        openConnectionTargetDialog()
    }

    @objc private func switchToLocalModeAction() {
        switchToLocalMode()
    }

    private func openConnectionTargetDialog() {
        if let existing = connectController, let win = existing.window {
            win.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }

        showMainWindow()
        var current = ClientTargetStore.load(hostConfigDir: hostConfigDir)
        if isRemoteMode && current.remoteUrl.isEmpty {
            current.mode = "remote"
            current.remoteUrl = remoteTargetUrl
            current.remoteLabel = remoteTargetLabel
        }

        let ctrl = ConnectionTargetWindowController(
            hostConfigDir: hostConfigDir,
            currentConfig: current,
            themeMode: currentThemeMode,
            themeStyle: currentThemeStyle
        ) { [weak self] saved in
            guard let self = self else { return }
            self.connectController = nil
            guard let nextCfg = saved else { return }
            ClientTargetStore.save(hostConfigDir: self.hostConfigDir, config: nextCfg)
            self.applySavedTargetConfigAndReload(nextCfg)
        }
        connectController = ctrl

        if let hostWin = mainWindow, let sheetWin = ctrl.window {
            hostWin.beginSheet(sheetWin, completionHandler: nil)
            ctrl.focusInitialField()
        } else {
            ctrl.showWindow(nil)
            ctrl.focusInitialField()
        }
    }

    private func switchToLocalMode() {
        var current = ClientTargetStore.load(hostConfigDir: hostConfigDir)
        current.mode = "local"
        ClientTargetStore.save(hostConfigDir: hostConfigDir, config: current)
        applySavedTargetConfigAndReload(current)
    }

    private var autoLoginAttemptedUrl: String?

    private func applySavedTargetConfigAndReload(_ cfg: ClientTargetConfig) {
        stopRemoteVerifyTimer()
        verifiedRemoteOrigin = ""
        autoLoginAttemptedUrl = nil
        inAuthGateFlow = false
        serverReady = false

        if cfg.mode == "remote" && !cfg.remoteUrl.isEmpty,
           let base = URL(string: cfg.remoteUrl) {
            isRemoteMode = true
            remoteTargetUrl = cfg.remoteUrl
            remoteTargetLabel = cfg.remoteLabel
            remoteBaseURL = base
            isRestartingServer = true
            syncConnectionModeUI()
            refreshMainWebViewShellScript()
            loadSplashHTML(subtitle: "\(currentRemoteSummary())에 연결하는 중...")
            let detached = detachBackendProcessForStop()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self = self else { return }
                self.terminateAndWaitBackendProcess(detached.process, logHandle: detached.logHandle, waitSeconds: 3.0)
                DispatchQueue.main.async {
                    self.isRestartingServer = false
                    self.connectToRemoteTarget()
                }
            }
            return
        }

        isRemoteMode = false
        remoteTargetUrl = ""
        remoteTargetLabel = ""
        remoteBaseURL = nil
        syncConnectionModeUI()
        refreshMainWebViewShellScript()
        loadSplashHTML(subtitle: "로컬 서버를 시작하는 중...")
        isRestartingServer = true
        let detached = detachBackendProcessForStop()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            self.terminateAndWaitBackendProcess(detached.process, logHandle: detached.logHandle, waitSeconds: 3.0)
            DispatchQueue.main.async {
                self.isRestartingServer = false
                self.startOrAttachBackendServer()
            }
        }
    }

    private func connectToRemoteTarget() {
        stopRemoteVerifyTimer()
        verifiedRemoteOrigin = ""
        inAuthGateFlow = false
        syncConnectionModeUI()
        guard let url = remoteBaseURL else {
            loadErrorHTML(
                title: "원격 서버 주소가 올바르지 않습니다",
                detail: remoteTargetUrl.isEmpty ? "연결할 서버 주소가 비어 있습니다." : remoteTargetUrl
            )
            return
        }
        mainWebView?.load(URLRequest(url: url))
    }

    private func stopRemoteVerifyTimer() {
        remoteVerifyTimer?.cancel()
        remoteVerifyTimer = nil
    }

    private func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        let sa = (a.scheme ?? "").lowercased()
        let sb = (b.scheme ?? "").lowercased()
        let ha = (a.host ?? "").lowercased()
        let hb = (b.host ?? "").lowercased()
        guard !sa.isEmpty && sa == sb && !ha.isEmpty && ha == hb else { return false }
        let pa = a.port ?? (sa == "https" ? 443 : 80)
        let pb = b.port ?? (sb == "https" ? 443 : 80)
        return pa == pb
    }

    private func showNotPaperdanaErrorPage(_ failedUrl: String) {
        stopRemoteVerifyTimer()
        let target = failedUrl.isEmpty ? remoteTargetUrl : failedUrl
        loadErrorHTML(
            title: "Paperdana 서버가 아닙니다",
            detail: "\(target)\n유효한 Paperdana 서버 응답(/api/version)을 확인할 수 없어 연결을 차단했습니다."
        )
    }

    private func verifyRemotePaperdanaPageIfNeeded() {
        guard isRemoteMode, let wv = mainWebView, let base = remoteBaseURL, let curUrl = wv.url else {
            return
        }
        let curStr = curUrl.absoluteString
        let lower = curStr.lowercased()
        if curStr.isEmpty || lower.hasPrefix("about:") || lower.hasPrefix("data:") || lower.hasPrefix("blob:") {
            return
        }

        if RemoteServerVerifier.isKnownAuthGateUrl(curUrl, originalBase: base) {
            inAuthGateFlow = true
            return
        }
        if !sameOrigin(curUrl, base) {
            if inAuthGateFlow || RemoteServerVerifier.isTrustedAuthRedirectUrl(curUrl) {
                inAuthGateFlow = true
                return
            }
            verifiedRemoteOrigin = ""
            showNotPaperdanaErrorPage(curStr)
            return
        } else {
            inAuthGateFlow = false
        }

        let curOrigin = "\(curUrl.scheme ?? "https")://\(curUrl.host ?? "")\(curUrl.port.map { ":\($0)" } ?? "")"
        if !verifiedRemoteOrigin.isEmpty && verifiedRemoteOrigin.caseInsensitiveCompare(curOrigin) == .orderedSame {
            tryDispatchAutoLoginToWeb()
            return
        }

        stopRemoteVerifyTimer()
        let nonce = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        remoteVerifyNonce = nonce

        // NAT-01: 페이지 JS fetch 주입 대신 WKHTTPCookieStore 쿠키(CF_Authorization 등) 연동 네이티브 HTTP 검증 수행
        wv.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self = self, self.isRemoteMode, self.remoteVerifyNonce == nonce else { return }
            let targetHost = (curUrl.host ?? "").lowercased()
            let isHttps = (curUrl.scheme?.lowercased() == "https")
            let reqPath = "/api/version"
            let cookiePairs: [String] = cookies.compactMap { c in
                let domain = c.domain.lowercased()
                let domainMatch: Bool
                if domain.hasPrefix(".") {
                    let bare = String(domain.dropFirst())
                    domainMatch = (targetHost == bare) || targetHost.hasSuffix(domain)
                } else {
                    domainMatch = (targetHost == domain)
                }
                guard domainMatch else { return nil }
                let cPath = c.path.isEmpty ? "/" : c.path
                let pathMatch = (cPath == "/") || (reqPath == cPath) || reqPath.hasPrefix(cPath.hasSuffix("/") ? cPath : cPath + "/")
                guard pathMatch else { return nil }
                if c.isSecure && !isHttps { return nil }
                if let exp = c.expiresDate, exp < Date() { return nil }
                return "\(c.name)=\(c.value)"
            }
            let cookieHeader = cookiePairs.isEmpty ? nil : cookiePairs.joined(separator: "; ")

            RemoteServerVerifier.probePaperdanaServer(curOrigin, cookieHeader: cookieHeader) { [weak self] probe in
                DispatchQueue.main.async {
                    guard let self = self, self.isRemoteMode, self.remoteVerifyNonce == nonce else { return }
                    switch probe.kind {
                    case .verifiedPaperdana:
                        self.verifiedRemoteOrigin = curOrigin
                        self.notifyWindowStateToWeb()
                        self.tryDispatchAutoLoginToWeb()
                    case .authGate:
                        self.inAuthGateFlow = true
                    default:
                        self.verifiedRemoteOrigin = ""
                        self.showNotPaperdanaErrorPage(self.mainWebView?.url?.absoluteString ?? self.remoteTargetUrl)
                    }
                }
            }
        }
    }

    @objc private func restartServerAction() {
        if isRemoteMode {
            connectToRemoteTarget()
            return
        }
        isRestartingServer = true
        loadSplashHTML(subtitle: "로컬 서버를 재시작하는 중...")
        let detached = detachBackendProcessForStop()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            self.terminateAndWaitBackendProcess(detached.process, logHandle: detached.logHandle, waitSeconds: 4.0)
            DispatchQueue.main.async {
                self.isRestartingServer = false
                self.startOrAttachBackendServer()
            }
        }
    }

    @objc private func quitAppAction() {
        NSApp.terminate(nil)
    }

    @objc private func reloadWebViewAction() {
        mainWebView?.reload()
    }

    @objc private func zoomInAction() {
        guard let wv = mainWebView else { return }
        let next = min(3.0, wv.pageZoom + 0.1)
        setWebViewZoom(next)
    }

    @objc private func zoomOutAction() {
        guard let wv = mainWebView else { return }
        let next = max(0.5, wv.pageZoom - 0.1)
        setWebViewZoom(next)
    }

    @objc private func resetZoomAction() {
        setWebViewZoom(1.0)
    }

    private func setWebViewZoom(_ factor: CGFloat) {
        guard let wv = mainWebView else { return }
        wv.pageZoom = factor
        let pct = Int((factor * 100.0).rounded())
        let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative({type:'paperdana:zoom_changed',percent:\(pct),factor:\(factor)});}catch(_){}"
        wv.evaluateJavaScript(js, completionHandler: nil)
    }

    private func notifyWindowStateToWeb() {
        guard let win = mainWindow, let wv = mainWebView else { return }
        let fullscreen = win.styleMask.contains(.fullScreen)
        let maximized = win.isZoomed && !fullscreen
        let active = win.isKeyWindow || (win.isMainWindow && NSApp.isActive)
        let leftInset = fullscreen ? 8 : measureTrafficLightsTrailingInset(win)
        let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative({type:'paperdana:win_state',maximized:\(maximized ? "true" : "false"),active:\(active ? "true" : "false"),fullscreen:\(fullscreen ? "true" : "false"),titlebarLeftInset:\(leftInset)});}catch(_){}"
        wv.evaluateJavaScript(js, completionHandler: nil)
    }

    // MARK: - Backend Process Management

    private func resolveRuntimePaths() -> (pythonExe: URL, appDir: URL, trayScript: URL)? {
        let env = ProcessInfo.processInfo.environment
        let fm = FileManager.default

        let resourceBase = Bundle.main.resourceURL
        guard let appDir = PaperdanaBrandAssets.resolveAppRootDir() else {
            return nil
        }

        let pythonExe: URL
        if let envPy = env["PAPERDANA_PYTHON_BIN"], !envPy.isEmpty {
            pythonExe = URL(fileURLWithPath: envPy)
        } else if let res = resourceBase {
            pythonExe = res.appendingPathComponent("runtime/python/bin/python3")
        } else {
            return nil
        }

        let trayScript = appDir.appendingPathComponent("backend/tray_app.py")
        guard fm.isExecutableFile(atPath: pythonExe.path), fm.fileExists(atPath: trayScript.path) else {
            return nil
        }
        return (pythonExe, appDir, trayScript)
    }

    private func readActivePort(defaultPort: Int = kDefaultPort) -> Int {
        guard let raw = try? String(contentsOf: portFileURL, encoding: .utf8) else {
            return defaultPort
        }
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let port = Int(cleaned), port > 0 && port <= 65535 {
            return port
        }
        return defaultPort
    }

    private func startOrAttachBackendServer() {
        serverReady = false
        statusAddressMenuItem?.title = "서버 시작 중..."

        // 이미 실행 중인 외부/이전 로컬 서버가 살아있다면 재사용
        let existingPort = readActivePort()
        if FileManager.default.fileExists(atPath: portFileURL.path) && probePingSync(port: existingPort) {
            onServerBecameReady(port: existingPort)
            return
        }

        try? FileManager.default.removeItem(at: portFileURL)
        try? FileManager.default.removeItem(at: pidFileURL)

        guard let paths = resolveRuntimePaths() else {
            loadErrorHTML(
                title: "Paperdana 실행 런타임을 찾을 수 없습니다",
                detail: "앱 번들이 손상되었을 수 있습니다. Paperdana.dmg에서 응용 프로그램 폴더로 다시 설치해 주세요."
            )
            statusAddressMenuItem?.title = "런타임 오류"
            return
        }

        let proc = Process()
        proc.executableURL = paths.pythonExe
        proc.arguments = [paths.trayScript.path]
        proc.currentDirectoryURL = paths.appDir

        var env = ProcessInfo.processInfo.environment
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONUTF8"] = "1"
        env["PYTHONNOUSERSITE"] = "1"
        env["PAPERDANA_HOST_CONFIG_DIR"] = hostConfigDir.path
        env["PAPERDANA_MACOS_APP"] = "1"
        env["PYTHONPATH"] = paths.appDir.path
        proc.environment = env

        try? logFileHandle?.close()
        logFileHandle = nil
        FileManager.default.createFile(atPath: launcherLogURL.path, contents: nil)
        if let fh = try? FileHandle(forWritingTo: launcherLogURL) {
            try? fh.truncate(atOffset: 0)
            proc.standardOutput = fh
            proc.standardError = fh
            logFileHandle = fh
        }

        proc.terminationHandler = { [weak self] finishedProc in
            DispatchQueue.main.async {
                self?.handleBackendExited(finishedProc)
            }
        }

        do {
            try proc.run()
            backendGeneration += 1
            backendProcess = proc
        } catch {
            try? logFileHandle?.close()
            logFileHandle = nil
            loadErrorHTML(
                title: "백엔드 서버를 시작하지 못했습니다",
                detail: error.localizedDescription
            )
            statusAddressMenuItem?.title = "서버 시작 실패"
            return
        }

        waitForServerReady(process: proc, generation: backendGeneration)
    }

    private func waitForServerReady(process: Process, generation: Int) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            let deadline = Date().addingTimeInterval(25.0)
            while Date() < deadline {
                if self.isTerminating || self.isRestartingServer || self.isRemoteMode {
                    return
                }
                if !process.isRunning {
                    break
                }
                if FileManager.default.fileExists(atPath: self.portFileURL.path) {
                    let port = self.readActivePort()
                    if self.probePingSync(port: port) {
                        DispatchQueue.main.async {
                            guard self.backendGeneration == generation,
                                  !self.isTerminating,
                                  !self.isRestartingServer,
                                  !self.isRemoteMode else { return }
                            self.onServerBecameReady(port: port)
                        }
                        return
                    }
                }
                Thread.sleep(forTimeInterval: 0.25)
            }

            DispatchQueue.main.async {
                if self.backendGeneration == generation && !self.serverReady && !self.isTerminating && !self.isRestartingServer && !self.isRemoteMode {
                    self.statusAddressMenuItem?.title = "서버 응답 없음"
                    let logTail = self.readLauncherLogTail()
                    self.loadErrorHTML(
                        title: "Paperdana 서버가 응답하지 않습니다",
                        detail: logTail.isEmpty ? "로그: \(self.launcherLogURL.path)" : logTail
                    )
                }
            }
        }
    }

    private func probePingSync(port: Int) -> Bool {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/system/ping") else { return false }
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        var req = URLRequest(url: url)
        req.timeoutInterval = 0.6
        URLSession.shared.dataTask(with: req) { _, resp, err in
            if err == nil, let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) {
                ok = true
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 0.8)
        return ok
    }

    private func onServerBecameReady(port: Int) {
        activePort = port
        serverReady = true
        statusAddressMenuItem?.title = "서버 실행 중 (localhost:\(port))"
        if let url = URL(string: "http://127.0.0.1:\(port)") {
            if pendingInitialLocalShow || !hasShownMainWindowOnce {
                pendingRevealAfterPageFinish = true
                scheduleInitialRevealFallback()
            }
            mainWebView?.load(URLRequest(url: url))
        } else if pendingInitialLocalShow || !hasShownMainWindowOnce {
            showMainWindow()
        }
    }

    private func handleBackendExited(_ finishedProc: Process) {
        let procId = ObjectIdentifier(finishedProc)
        let wasIntentionallyStopped = intentionallyStoppedProcessIds.remove(procId) != nil
        let isCurrentProc = (backendProcess === finishedProc)

        if isCurrentProc {
            try? logFileHandle?.close()
            logFileHandle = nil
            backendProcess = nil
            serverReady = false
        }

        if wasIntentionallyStopped || !isCurrentProc || isTerminating || isRestartingServer || isRemoteMode {
            return
        }

        // 웹 UI에서 /api/system/restart 등을 호출해 정상 종료(status == 0)된 경우 자동 재기동
        let now = Date()
        unexpectedExitTimestamps = unexpectedExitTimestamps.filter { now.timeIntervalSince($0) < 15.0 }
        if finishedProc.terminationStatus == 0 && unexpectedExitTimestamps.count < 3 {
            unexpectedExitTimestamps.append(now)
            statusAddressMenuItem?.title = "서버 재연결 중..."
            loadSplashHTML(subtitle: "서버를 다시 시작하는 중...")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                guard let self = self,
                      !self.isTerminating,
                      !self.isRestartingServer,
                      !self.isRemoteMode else { return }
                self.startOrAttachBackendServer()
            }
            return
        }

        statusAddressMenuItem?.title = "서버 중지됨 (종료 코드 \(finishedProc.terminationStatus))"
        let logTail = readLauncherLogTail()
        loadErrorHTML(
            title: "백엔드 서버가 예기치 않게 종료되었습니다 (코드 \(finishedProc.terminationStatus))",
            detail: logTail
        )
    }

    private func detachBackendProcessForStop() -> (process: Process?, logHandle: FileHandle?) {
        let proc = backendProcess
        let fh = logFileHandle
        if let p = proc {
            intentionallyStoppedProcessIds.insert(ObjectIdentifier(p))
        }
        backendGeneration += 1
        backendProcess = nil
        logFileHandle = nil
        serverReady = false
        return (proc, fh)
    }

    private func terminateAndWaitBackendProcess(_ proc: Process?, logHandle: FileHandle?, waitSeconds: TimeInterval) {
        if let proc = proc, proc.isRunning {
            proc.terminate() // SIGTERM -> tray_app.py가 안전 백업 및 잠금 해제 후 종료
            let deadline = Date().addingTimeInterval(waitSeconds)
            while proc.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if proc.isRunning {
                kill(proc.processIdentifier, SIGKILL)
            }
        }
        try? logHandle?.close()
    }

    private func stopBackendServer(waitSeconds: TimeInterval) {
        let detached = detachBackendProcessForStop()
        terminateAndWaitBackendProcess(detached.process, logHandle: detached.logHandle, waitSeconds: waitSeconds)
    }

    private func readLauncherLogTail() -> String {
        guard let text = try? String(contentsOf: launcherLogURL, encoding: .utf8) else {
            return ""
        }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        return lines.suffix(12).joined(separator: "\n")
    }

    // MARK: - Splash & Error Pages

    private func loadSplashHTML(subtitle: String) {
        let p = PaperdanaThemePalette.resolve(mode: currentThemeMode, style: currentThemeStyle)
        let escaped = subtitle
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let html = """
        <!doctype html>
        <html lang="ko">
        <head>
        <meta charset="utf-8">
        <style>
          \(PaperdanaBrandAssets.outfitFontCSS)
          :root {
            color-scheme: \(p.isDark ? "dark" : "light");
            --bg: \(p.bg);
            --surface: \(p.surface);
            --text: \(p.textMain);
            --text-muted: \(p.textMuted);
            --accent: \(p.accent);
            --accent-soft: \(p.accentSoft);
            --grad-start: \(p.gradStart);
            --grad-end: \(p.gradEnd);
          }
          body {
            margin: 0; height: 100vh; display: flex; flex-direction: column;
            align-items: center; justify-content: center; gap: 14px;
            font-family: 'Outfit', -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard GOV", "Pretendard", sans-serif;
            background: var(--bg); color: var(--text);
            -webkit-font-smoothing: antialiased;
            user-select: none;
          }
          .brand-row {
            display: inline-flex;
            align-items: center;
            gap: 10px;
          }
          .brand-icon {
            width: 28px;
            height: 28px;
            display: block;
            flex-shrink: 0;
          }
          .title {
            font-family: 'Outfit', -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
            font-size: 23px;
            font-weight: 700;
            letter-spacing: -0.5px;
            line-height: 1.2;
            background: linear-gradient(135deg, var(--grad-start), var(--grad-end));
            -webkit-background-clip: text;
            background-clip: text;
            -webkit-text-fill-color: transparent;
          }
          .sub { font-size: 13px; color: var(--text-muted); }
          .spinner {
            width: 22px; height: 22px; border-radius: 50%;
            border: 2.5px solid var(--accent-soft);
            border-top-color: var(--accent);
            animation: spin 0.85s linear infinite;
          }
          @keyframes spin { to { transform: rotate(360deg); } }
        </style>
        </head>
        <body>
          <div class="brand-row">
            \(PaperdanaBrandAssets.brandEmblemSVG(gradId: "pdSplashGrad", palette: p))
            <span class="title">Paperdana</span>
          </div>
          <div class="spinner"></div>
          <div class="sub">\(escaped)</div>
        </body>
        </html>
        """
        mainWebView?.loadHTMLString(html, baseURL: nil)
    }

    private func loadErrorHTML(title: String, detail: String) {
        let p = PaperdanaThemePalette.resolve(mode: currentThemeMode, style: currentThemeStyle)
        let escTitle = title
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let escDetail = detail
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let nonce = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        errorPageNonce = nonce
        showingInternalErrorPage = true
        let switchLocalBtn = isRemoteMode
            ? "<button type=\"button\" class=\"secondary\" onclick=\"window.chrome.webview.postMessage({type:'paperdana:switch_local',nonce:'\(nonce)'})\">로컬 서재로 복귀</button>"
            : ""
        let html = """
        <!doctype html>
        <html lang="ko">
        <head>
        <meta charset="utf-8">
        <style>
          \(PaperdanaBrandAssets.outfitFontCSS)
          :root {
            color-scheme: \(p.isDark ? "dark" : "light");
            --bg: \(p.bg);
            --surface: \(p.surface);
            --card-bg: \(p.cardBg);
            --input-bg: \(p.inputBg);
            --border: \(p.border);
            --border-strong: \(p.borderStrong);
            --text-bright: \(p.textBright);
            --text: \(p.textMain);
            --text-muted: \(p.textMuted);
            --accent: \(p.accent);
            --accent-hover: \(p.accentHover);
            --accent-text: \(p.accentText);
            --grad-start: \(p.gradStart);
            --grad-end: \(p.gradEnd);
          }
          body {
            margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center;
            font-family: 'Outfit', -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard GOV", "Pretendard", sans-serif;
            background: var(--bg); color: var(--text); padding: 24px; box-sizing: border-box;
            -webkit-font-smoothing: antialiased;
          }
          .card {
            max-width: 560px; width: 100%;
            background: var(--surface); border: 1px solid var(--border);
            border-radius: 12px; padding: 22px 24px;
          }
          .brand-row {
            display: inline-flex; align-items: center; gap: 8px;
            margin-bottom: 12px;
          }
          .brand-icon { width: 22px; height: 22px; display: block; flex-shrink: 0; }
          .brand-title {
            font-family: 'Outfit', -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
            font-size: 17px; font-weight: 700; letter-spacing: -0.4px; line-height: 1.2;
            background: linear-gradient(135deg, var(--grad-start), var(--grad-end));
            -webkit-background-clip: text; background-clip: text;
            -webkit-text-fill-color: transparent;
          }
          h1 { font-size: 17px; font-weight: 700; color: var(--text-bright); margin: 0 0 10px; }
          pre {
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 11px; line-height: 1.45; white-space: pre-wrap; word-break: break-word;
            padding: 12px; border-radius: 8px; background: var(--input-bg); border: 1px solid var(--border);
            color: var(--text); max-height: 220px; overflow: auto; margin: 0;
          }
          .actions { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 8px; }
          button {
            font: inherit;
            padding: 8px 16px; border: 1px solid transparent; border-radius: 8px;
            background: var(--accent); color: var(--accent-text); font-size: 13px; font-weight: 600; cursor: pointer;
          }
          button:hover { background: var(--accent-hover); }
          button.secondary {
            background: var(--card-bg); color: var(--text-bright); border-color: var(--border-strong);
          }
        </style>
        </head>
        <body>
          <div class="card">
            <div class="brand-row">
              \(PaperdanaBrandAssets.brandEmblemSVG(gradId: "pdErrGrad", palette: p))
              <span class="brand-title">Paperdana</span>
            </div>
            <h1>\(escTitle)</h1>
            <pre>\(escDetail)</pre>
            <div class="actions">
              <button type="button" onclick="window.chrome.webview.postMessage({type:'paperdana:retry_start',nonce:'\(nonce)'})">다시 시도</button>
              <button type="button" class="secondary" onclick="window.chrome.webview.postMessage({type:'paperdana:open_connect',nonce:'\(nonce)'})">원격 서버 연결 설정...</button>
              \(switchLocalBtn)
            </div>
          </div>
        </body>
        </html>
        """
        cancelInitialRevealFallback()
        pendingInitialLocalShow = false
        pendingRevealAfterPageFinish = false
        mainWebView?.loadHTMLString(html, baseURL: nil)
        showMainWindow()
    }

    // MARK: - WKScriptMessageHandler (JS <-> Native Bridge)

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == kBridgeHandlerName,
              message.frameInfo.isMainFrame,
              message.webView === mainWebView,
              let dict = message.body as? [String: Any],
              let msgType = dict["type"] as? String else {
            return
        }

        // NAT-02: 메인 프레임 + 오리진 검증 (내장 에러 페이지는 nonce 일치 시 제한된 제어 메시지만 허용)
        let origin = message.frameInfo.securityOrigin
        let originProto = origin.protocol.lowercased()
        let originHost = origin.host.lowercased()
        let msgNonce = (dict["nonce"] as? String) ?? ""
        let isInternalErrorMsg = showingInternalErrorPage &&
            !errorPageNonce.isEmpty &&
            msgNonce == errorPageNonce &&
            (originProto.isEmpty || originProto == "about" || originProto == "null" || originProto == "file")

        if isInternalErrorMsg {
            switch msgType {
            case "paperdana:retry_start":
                showingInternalErrorPage = false
                errorPageNonce = ""
                restartServerAction()
            case "paperdana:copy_files", "paperdana:native_share", "paperdana:compose_email", "paperdana:reveal_files":
            let reqId = dict["id"] as? String ?? ""
            var urls: [URL] = []
            if !isRemoteMode, let rawPaths = dict["paths"] as? [String] {
                let fm = FileManager.default
                for raw in rawPaths {
                    let p = (raw as NSString).standardizingPath
                    var isDir: ObjCBool = false
                    guard fm.fileExists(atPath: p, isDirectory: &isDir), !isDir.boolValue else { continue }
                    let ext = (p as NSString).pathExtension.lowercased()
                    guard ext == "pdf" || ext == "zip" else { continue }
                    let norm = p.lowercased()
                    guard norm.contains("/.cache/share_staging/") || norm.contains("/papers/") else { continue }
                    urls.append(URL(fileURLWithPath: p))
                }
            }
            var ok = false
            var errCode = ""
            if isRemoteMode {
                errCode = "remote_not_supported"
            } else if urls.isEmpty {
                errCode = "no_valid_files"
            } else if msgType == "paperdana:copy_files" {
                let pb = NSPasteboard.general
                pb.clearContents()
                ok = pb.writeObjects(urls as [NSURL])
                if !ok { errCode = "clipboard_failed" }
            } else if msgType == "paperdana:reveal_files" {
                NSWorkspace.shared.activateFileViewerSelecting(urls)
                ok = true
            } else if msgType == "paperdana:compose_email" {
                if let svc = NSSharingService(named: .composeEmail), svc.canPerform(withItems: urls) {
                    if let subj = dict["subject"] as? String, !subj.isEmpty {
                        svc.subject = subj
                    }
                    svc.perform(withItems: urls)
                    ok = true
                } else {
                    errCode = "no_mail_client"
                }
            } else if msgType == "paperdana:native_share" {
                if let wv = mainWebView {
                    let picker = NSSharingServicePicker(items: urls)
                    let rect = NSRect(x: wv.bounds.midX, y: wv.bounds.midY, width: 1, height: 1)
                    picker.show(relativeTo: rect, of: wv, preferredEdge: .minY)
                    ok = true
                } else {
                    errCode = "share_unavailable"
                }
            }
            if let wv = mainWebView {
                let payload: [String: Any] = [
                    "type": "paperdana:native_share_result",
                    "id": reqId,
                    "action": msgType,
                    "ok": ok,
                    "error": errCode,
                ]
                if let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
                   let jsonStr = String(data: jsonData, encoding: .utf8) {
                    let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative(\(jsonStr));}catch(_){}"
                    wv.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "paperdana:open_connect":
                openConnectionTargetDialog()
            case "paperdana:switch_local":
                showingInternalErrorPage = false
                errorPageNonce = ""
                switchToLocalMode()
            default:
                break
            }
            return
        }

        let isTrustedOrigin: Bool
        if isRemoteMode, let base = remoteBaseURL {
            let baseProto = (base.scheme ?? "https").lowercased()
            let baseHost = (base.host ?? "").lowercased()
            let basePort = base.port ?? (baseProto == "https" ? 443 : 80)
            let msgPort = origin.port == 0 ? (originProto == "https" ? 443 : 80) : origin.port
            let curPath = (message.frameInfo.request.url?.path ?? "").lowercased()
            var remoteVerified = false
            if !verifiedRemoteOrigin.isEmpty, let verifiedUrl = URL(string: verifiedRemoteOrigin) {
                let vProto = (verifiedUrl.scheme ?? "https").lowercased()
                let vHost = (verifiedUrl.host ?? "").lowercased()
                let vPort = verifiedUrl.port ?? (vProto == "https" ? 443 : 80)
                remoteVerified = (originProto == vProto) && (originHost == vHost) && (msgPort == vPort)
            }
            isTrustedOrigin = (originProto == baseProto) && (originHost == baseHost) && (msgPort == basePort) && !curPath.hasPrefix("/cdn-cgi/access") && remoteVerified
        } else {
            isTrustedOrigin = (originProto == "http" || originProto == "https") &&
                (originHost == "127.0.0.1" || originHost == "localhost" || originHost == "::1")
        }
        guard isTrustedOrigin else { return }

        switch msgType {
        case "paperdana:theme":
            let theme = ((dict["theme"] as? String) ?? "light").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            currentThemeMode = (theme == "dark") ? "dark" : "light"
            if let st = dict["style"] as? String, !st.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                currentThemeStyle = st.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            }
            mainWindow?.appearance = NSAppearance(named: currentThemeMode == "dark" ? .darkAqua : .aqua)
            if let hex = dict["captionColor"] as? String, let color = NSColor(hexString: hex) {
                mainWindow?.backgroundColor = color
            }
        case "paperdana:reset_zoom":
            resetZoomAction()
        case "paperdana:get_zoom":
            if let wv = mainWebView {
                setWebViewZoom(wv.pageZoom)
            }
        case "paperdana:get_win_state":
            notifyWindowStateToWeb()
        case "paperdana:win_drag":
            if let win = mainWindow,
               !win.styleMask.contains(.fullScreen),
               (NSEvent.pressedMouseButtons & 1) != 0,
               let evt = (mainWebView as? PaperdanaMainWebView)?.lastMouseDownEvent ?? NSApp.currentEvent {
                win.performDrag(with: evt)
            }
        case "paperdana:win_minimize":
            mainWindow?.miniaturize(nil)
        case "paperdana:win_toggle_maximize":
            if let win = mainWindow, !win.styleMask.contains(.fullScreen) {
                win.zoom(nil)
                notifyWindowStateToWeb()
            }
        case "paperdana:win_close":
            mainWindow?.performClose(nil)
        case "paperdana:clipboard_read":
            let reqId = dict["id"] as? String ?? ""
            let clipText = NSPasteboard.general.string(forType: .string) ?? ""
            if let wv = mainWebView {
                let payload: [String: Any] = [
                    "type": "paperdana:clipboard_read_result",
                    "id": reqId,
                    "ok": true,
                    "text": clipText,
                ]
                if let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
                   let jsonStr = String(data: jsonData, encoding: .utf8) {
                    let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative(\(jsonStr));}catch(_){}"
                    wv.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "paperdana:clipboard_write":
            let reqId = dict["id"] as? String ?? ""
            let clipText = dict["text"] as? String ?? ""
            let pb = NSPasteboard.general
            pb.clearContents()
            let ok = clipText.isEmpty ? true : pb.setString(clipText, forType: .string)
            if let wv = mainWebView {
                let payload: [String: Any] = [
                    "type": "paperdana:clipboard_write_result",
                    "id": reqId,
                    "ok": ok,
                ]
                if let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
                   let jsonStr = String(data: jsonData, encoding: .utf8) {
                    let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative(\(jsonStr));}catch(_){}"
                    wv.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "paperdana:copy_files", "paperdana:native_share", "paperdana:compose_email", "paperdana:reveal_files":
            let reqId = dict["id"] as? String ?? ""
            var urls: [URL] = []
            if !isRemoteMode, let rawPaths = dict["paths"] as? [String] {
                let fm = FileManager.default
                for raw in rawPaths {
                    let p = (raw as NSString).standardizingPath
                    var isDir: ObjCBool = false
                    guard fm.fileExists(atPath: p, isDirectory: &isDir), !isDir.boolValue else { continue }
                    let ext = (p as NSString).pathExtension.lowercased()
                    guard ext == "pdf" || ext == "zip" else { continue }
                    let norm = p.lowercased()
                    guard norm.contains("/.cache/share_staging/") || norm.contains("/papers/") else { continue }
                    urls.append(URL(fileURLWithPath: p))
                }
            }
            var ok = false
            var errCode = ""
            if isRemoteMode {
                errCode = "remote_not_supported"
            } else if urls.isEmpty {
                errCode = "no_valid_files"
            } else if msgType == "paperdana:copy_files" {
                let pb = NSPasteboard.general
                pb.clearContents()
                ok = pb.writeObjects(urls as [NSURL])
                if !ok { errCode = "clipboard_failed" }
            } else if msgType == "paperdana:reveal_files" {
                NSWorkspace.shared.activateFileViewerSelecting(urls)
                ok = true
            } else if msgType == "paperdana:compose_email" {
                if let svc = NSSharingService(named: .composeEmail), svc.canPerform(withItems: urls) {
                    if let subj = dict["subject"] as? String, !subj.isEmpty {
                        svc.subject = subj
                    }
                    svc.perform(withItems: urls)
                    ok = true
                } else {
                    errCode = "no_mail_client"
                }
            } else if msgType == "paperdana:native_share" {
                if let wv = mainWebView {
                    let picker = NSSharingServicePicker(items: urls)
                    let rect = NSRect(x: wv.bounds.midX, y: wv.bounds.midY, width: 1, height: 1)
                    picker.show(relativeTo: rect, of: wv, preferredEdge: .minY)
                    ok = true
                } else {
                    errCode = "share_unavailable"
                }
            }
            if let wv = mainWebView {
                let payload: [String: Any] = [
                    "type": "paperdana:native_share_result",
                    "id": reqId,
                    "action": msgType,
                    "ok": ok,
                    "error": errCode,
                ]
                if let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
                   let jsonStr = String(data: jsonData, encoding: .utf8) {
                    let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative(\(jsonStr));}catch(_){}"
                    wv.evaluateJavaScript(js, completionHandler: nil)
                }
            }
        case "paperdana:open_connect":
            openConnectionTargetDialog()
        case "paperdana:switch_local":
            switchToLocalMode()
        case "paperdana:retry_start":
            restartServerAction()
        default:
            break
        }
    }

    // MARK: - Shared WKWebView Helpers (Links, Downloads, Panels, Alerts)

    func isExternalWebURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "mailto" { return true }
        guard scheme == "http" || scheme == "https" else { return false }
        let host = (url.host ?? "").lowercased()
        if isRemoteMode, let base = remoteBaseURL {
            if sameOrigin(url, base) {
                return false
            }
            if RemoteServerVerifier.isKnownAuthGateUrl(url, originalBase: base) ||
                (inAuthGateFlow && RemoteServerVerifier.isTrustedAuthRedirectUrl(url)) {
                return false
            }
            return true
        }
        return host != "127.0.0.1" && host != "localhost" && host != "::1"
    }

    func removeChildWindow(_ controller: ChildWebWindowController) {
        childControllers.removeAll { $0 === controller }
    }

    func handleCreateWebView(
        configuration: WKWebViewConfiguration,
        navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            let scheme = (url.scheme ?? "").lowercased()
            if !scheme.isEmpty && scheme != "http" && scheme != "https" && scheme != "about" {
                return nil
            }
            if isExternalWebURL(url) {
                NSWorkspace.shared.open(url)
                return nil
            }
        }

        let baseFrame = mainWindow?.frame ?? (NSScreen.main?.visibleFrame ?? NSRect(x: 100, y: 100, width: 1100, height: 780))
        let w = CGFloat(windowFeatures.width?.doubleValue ?? Double(min(1100, baseFrame.width * 0.88)))
        let h = CGFloat(windowFeatures.height?.doubleValue ?? Double(min(780, baseFrame.height * 0.88)))
        let popupFrame = NSRect(
            x: baseFrame.midX - w / 2.0,
            y: baseFrame.midY - h / 2.0,
            width: max(680, w),
            height: max(500, h)
        )

        // noopener 팝업은 window.opener가 nil이므로 mainWebView의 isChildWindow=false 스크립트를 그대로 쓰면
        // 중복 커스텀 타이틀바 및 mainWebView 전용 브리지 메시지 호출이 발생한다. 전용 컨트롤러로 분리한다.
        let childController = WKUserContentController()
        childController.addUserScript(makeBridgeUserScript(isChildWindow: true, titlebarLeftInset: 0))
        configuration.userContentController = childController

        let child = ChildWebWindowController(
            configuration: configuration,
            initialRequest: nil,
            frame: popupFrame,
            appDelegate: self
        )
        childControllers.append(child)
        child.show()
        return child.webView
    }

    private func runModalAlert(_ alert: NSAlert, on parentWindow: NSWindow?, completion: @escaping (NSApplication.ModalResponse) -> Void) {
        if let win = parentWindow {
            alert.beginSheetModal(for: win, completionHandler: completion)
        } else {
            completion(alert.runModal())
        }
    }

    func promptDownloadDestination(
        suggestedFilename: String,
        parentWindow: NSWindow?,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename.isEmpty ? "download" : suggestedFilename
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.canCreateDirectories = true
        if let win = parentWindow {
            panel.beginSheetModal(for: win) { response in
                completionHandler(response == .OK ? panel.url : nil)
            }
        } else {
            completionHandler(panel.runModal() == .OK ? panel.url : nil)
        }
    }

    func showDownloadErrorAlert(_ error: Error, parentWindow: NSWindow?) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "파일 다운로드 실패"
        alert.informativeText = error.localizedDescription
        runModalAlert(alert, on: parentWindow) { _ in }
    }

    func presentFileOpenPanel(
        parameters: WKOpenPanelParameters,
        parentWindow: NSWindow?,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        if let win = parentWindow {
            panel.beginSheetModal(for: win) { response in
                completionHandler(response == .OK ? panel.urls : nil)
            }
        } else {
            completionHandler(panel.runModal() == .OK ? panel.urls : nil)
        }
    }

    func presentJSAlert(message: String, parentWindow: NSWindow?, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "Paperdana"
        alert.informativeText = message
        alert.addButton(withTitle: "확인")
        runModalAlert(alert, on: parentWindow) { _ in
            completionHandler()
        }
    }

    func presentJSConfirm(message: String, parentWindow: NSWindow?, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "Paperdana"
        alert.informativeText = message
        alert.addButton(withTitle: "확인")
        alert.addButton(withTitle: "취소")
        runModalAlert(alert, on: parentWindow) { response in
            completionHandler(response == .alertFirstButtonReturn)
        }
    }

    func presentJSPrompt(
        prompt: String,
        defaultText: String?,
        parentWindow: NSWindow?,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Paperdana"
        alert.informativeText = prompt
        alert.addButton(withTitle: "확인")
        alert.addButton(withTitle: "취소")

        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input

        runModalAlert(alert, on: parentWindow) { response in
            completionHandler(response == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }

    // MARK: - Main WKNavigationDelegate / WKUIDelegate / WKDownloadDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === mainWebView else { return }
        notifyWindowStateToWeb()
        if let curScheme = webView.url?.scheme?.lowercased(),
           curScheme == "http" || curScheme == "https" {
            showingInternalErrorPage = false
            errorPageNonce = ""
            if pendingRevealAfterPageFinish {
                revealPendingMainWindow()
            }
        }
        if isRemoteMode {
            verifyRemotePaperdanaPageIfNeeded()
        }
    }

    private func tryDispatchAutoLoginToWeb() {
        guard isRemoteMode, !remoteTargetUrl.isEmpty, let wv = mainWebView, let base = remoteBaseURL else { return }
        if let prev = autoLoginAttemptedUrl, prev.caseInsensitiveCompare(remoteTargetUrl) == .orderedSame {
            return
        }
        guard let cur = wv.url else { return }
        let sameScheme = (cur.scheme ?? "").caseInsensitiveCompare(base.scheme ?? "") == .orderedSame
        let sameHost = (cur.host ?? "").caseInsensitiveCompare(base.host ?? "") == .orderedSame
        let samePort = (cur.port ?? (cur.scheme?.lowercased() == "https" ? 443 : 80))
            == (base.port ?? (base.scheme?.lowercased() == "https" ? 443 : 80))
        guard sameScheme && sameHost && samePort else {
            // 외부 SSO / Cloudflare Access 페이지에는 저장된 접속 키를 절대 전달하지 않는다.
            return
        }
        if RemoteServerVerifier.isKnownAuthGateUrl(cur, originalBase: base) {
            // NAT-01: 동일 오리진 /cdn-cgi/access 게이트에는 키를 송출하거나 플래그를 소진하지 않는다.
            return
        }
        let curOrigin = "\(cur.scheme ?? "https")://\(cur.host ?? "")\(cur.port.map { ":\($0)" } ?? "")"
        guard !verifiedRemoteOrigin.isEmpty && verifiedRemoteOrigin.caseInsensitiveCompare(curOrigin) == .orderedSame else {
            // NAT-01: 네이티브 검증이 완료된 오리진에서만 자동 로그인 키를 전달한다.
            return
        }
        autoLoginAttemptedUrl = remoteTargetUrl
        guard let savedKey = ClientRemoteKeyStore.loadKey(url: remoteTargetUrl), !savedKey.isEmpty else {
            let nonePayload: [String: String] = ["type": "paperdana:auto_login_none"]
            if let noneData = try? JSONSerialization.data(withJSONObject: nonePayload, options: []),
               let noneStr = String(data: noneData, encoding: .utf8) {
                let noneJs = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative(\(noneStr));}catch(_){}"
                wv.evaluateJavaScript(noneJs, completionHandler: nil)
            }
            return
        }
        let payload: [String: String] = ["type": "paperdana:auto_login", "key": savedKey]
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let jsonStr = String(data: jsonData, encoding: .utf8) else { return }
        let js = "try{window.chrome&&window.chrome.webview&&window.chrome.webview._dispatchFromNative(\(jsonStr));}catch(_){}"
        wv.evaluateJavaScript(js, completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === mainWebView else { return }
        let nsErr = error as NSError
        if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
            return
        }
        if !isRemoteMode {
            if pendingRevealAfterPageFinish || !hasShownMainWindowOnce {
                loadErrorHTML(title: "로컬 서버 화면을 불러오지 못했습니다", detail: error.localizedDescription)
            }
            return
        }
        stopRemoteVerifyTimer()
        loadErrorHTML(title: "원격 서버에 연결할 수 없습니다", detail: error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === mainWebView else { return }
        let nsErr = error as NSError
        if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
            return
        }
        if !isRemoteMode {
            if pendingRevealAfterPageFinish || !hasShownMainWindowOnce {
                loadErrorHTML(title: "로컬 페이지를 불러오지 못했습니다", detail: error.localizedDescription)
            }
            return
        }
        stopRemoteVerifyTimer()
        loadErrorHTML(title: "원격 페이지를 불러오지 못했습니다", detail: error.localizedDescription)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow, preferences)
            return
        }
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download, preferences)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme != "http" && scheme != "https" && scheme != "about" && scheme != "blob" && scheme != "data" {
            if scheme == "mailto" {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel, preferences)
            return
        }
        if isExternalWebURL(url) {
            if navigationAction.navigationType == .linkActivated {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel, preferences)
            return
        }
        decisionHandler(.allow, preferences)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if let httpResp = navigationResponse.response as? HTTPURLResponse,
           let disp = httpResp.value(forHTTPHeaderField: "Content-Disposition"),
           disp.lowercased().contains("attachment") {
            decisionHandler(.download)
            return
        }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        promptDownloadDestination(suggestedFilename: suggestedFilename, parentWindow: mainWindow, completionHandler: completionHandler)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        showDownloadErrorAlert(error, parentWindow: mainWindow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        return handleCreateWebView(configuration: configuration, navigationAction: navigationAction, windowFeatures: windowFeatures)
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        presentFileOpenPanel(parameters: parameters, parentWindow: mainWindow, completionHandler: completionHandler)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        presentJSAlert(message: message, parentWindow: mainWindow, completionHandler: completionHandler)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        presentJSConfirm(message: message, parentWindow: mainWindow, completionHandler: completionHandler)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        presentJSPrompt(prompt: prompt, defaultText: defaultText, parentWindow: mainWindow, completionHandler: completionHandler)
    }
}

// MARK: - Entry Point

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
withExtendedLifetime(delegate) {
    app.run()
}
