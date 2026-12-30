import SwiftUI
import UIKit
import WebKit

struct WebScreen: UIViewRepresentable {
    let host: WebHost
    func makeUIView(context: Context) -> WKWebView { host.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// Shows the page in Web/ and gives it what a web page cannot do: glasses, microphone, mobile data, Keychain and files.
@MainActor
final class WebHost: NSObject, ObservableObject, WKScriptMessageHandlerWithReply {
    let webView: WKWebView
    private let frames = FrameStore()
    private let glasses: Glasses
    private let microphone = Microphone()

    override init() {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(PageFiles(frames: frames), forURLScheme: "edith")
        webView = WKWebView(frame: .zero, configuration: config)
        glasses = Glasses(frames: frames)
        super.init()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "edith")
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.contentInsetAdjustmentBehavior = .always
        #if DEBUG
        webView.isInspectable = true // Safari on the Mac: Develop > iPhone > EDITH.
        #endif
        glasses.onChange = { [weak self] status in self?.emit("glasses", status) }
        microphone.onAudio = { [weak self] pcm in self?.emit("audio", pcm.base64EncodedString()) }
        microphone.onProblem = { [weak self] text in self?.emit("microphone", text) }
        webView.load(URLRequest(url: URL(string: "edith://app/index.html")!))
    }

    /// Calls window.edithEvent(kind, value) in the page.
    nonisolated private func emit(_ kind: String, _ value: Any) {
        guard let data = try? JSONSerialization.data(withJSONObject: [kind, value]),
              let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript("window.edithEvent && window.edithEvent(...\(json))", completionHandler: nil)
        }
    }

    // The page calls this. The second value is an error message.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "edith",
              let body = message.body as? [String: Any], let type = body["type"] as? String else { return (nil, "Not allowed") }
        do {
            return (try await answer(type, body), nil)
        } catch {
            return (nil, (error as? EdithError)?.message ?? error.localizedDescription)
        }
    }

    private func answer(_ type: String, _ body: [String: Any]) async throws -> Any {
        switch type {
        case "key_state":
            return Keychain.read() != nil
        case "key_set":
            let key = (body["key"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard key.range(of: "^[A-Za-z0-9._-]{20,200}$", options: .regularExpression) != nil else { throw EdithError("That does not look like a Gemini API key.") }
            try Keychain.save(key)
            return true
        case "key_delete":
            Keychain.delete()
            return true
        case "gemini":
            guard let key = Keychain.read() else { throw EdithError("Add your Gemini API key first.") }
            guard let text = body["body"] as? String, let model = body["model"] as? String else { throw EdithError("Bad request") }
            return try await Gemini.generate(model: model, body: Data(text.utf8), key: key, preferCellular: glasses.active)
        case "glasses":
            let on = body["on"] as? Bool == true
            UIApplication.shared.isIdleTimerDisabled = on // A locked phone ends the video.
            if on { glasses.start() } else { glasses.stop() }
            return true
        case "microphone":
            if body["on"] as? Bool == true { return try await microphone.start(useGlasses: body["glasses"] as? Bool == true) }
            microphone.stop()
            return true
        case "save":
            guard let test = body["test"] as? String, let name = body["name"] as? String, let data = Data(base64Encoded: body["data"] as? String ?? "") else { throw EdithError("Bad request") }
            try SavedTests.write(test: test, name: name, data: data)
            return true
        case "saved":
            return SavedTests.answers()
        case "saved_clear":
            try SavedTests.clear()
            return true
        default:
            throw EdithError("Unknown request")
        }
    }
}

struct EdithError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

/// The newest video picture, as JPEG. Older ones are dropped and nothing is stored.
final class FrameStore {
    private let lock = NSLock()
    private var jpeg: Data?
    func put(_ data: Data?) { lock.lock(); jpeg = data; lock.unlock() }
    func take() -> Data? { lock.lock(); defer { jpeg = nil; lock.unlock() }; return jpeg }
}

/// Serves the bundled Web folder as edith://app/... and the newest picture as edith://app/frame.jpg.
final class PageFiles: NSObject, WKURLSchemeHandler {
    private let frames: FrameStore
    private let root = Bundle.main.bundleURL.appendingPathComponent("Web").standardizedFileURL
    private let types = ["html": "text/html; charset=utf-8", "mjs": "text/javascript", "js": "text/javascript", "css": "text/css", "wasm": "application/wasm"]
    init(frames: FrameStore) { self.frames = frames }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var headers = ["Cache-Control": "no-store"]
        var data = Data()
        var status = 200
        if url.path == "/frame.jpg" {
            if let jpeg = frames.take() { data = jpeg; headers["Content-Type"] = "image/jpeg" } else { status = 204 }
        } else {
            let file = root.appendingPathComponent(url.path).standardizedFileURL
            if file.path.hasPrefix(root.path + "/"), let found = try? Data(contentsOf: file, options: .mappedIfSafe) {
                data = found
                headers["Content-Type"] = types[file.pathExtension] ?? "application/octet-stream"
                // The face library tries to report usage to Google. The page may only talk to this app.
                headers["Content-Security-Policy"] = "connect-src 'self' edith: data: blob:"
            } else {
                status = 404
            }
        }
        headers["Content-Length"] = String(data.count)
        task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {} // Every answer is complete before start() returns.
}
