import Foundation
import Network

/// One Gemini request. While the phone is on the glasses' Wi-Fi, which has no internet, it goes over mobile data.
enum Gemini {
    private static let host = "generativelanguage.googleapis.com"

    /// Returns ["status": code, "text": answer].
    static func generate(model: String, body: Data, key: String, preferCellular: Bool) async throws -> [String: Any] {
        guard model.range(of: "^[a-z0-9.-]{3,60}$", options: .regularExpression) != nil else { throw EdithError("Bad model name") }
        let path = "/v1beta/models/\(model):generateContent"
        if preferCellular, let answer = try? await cellular(path: path, body: body, key: key) { return answer }
        var request = URLRequest(url: URL(string: "https://\(host)\(path)")!, timeoutInterval: 25)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(key, forHTTPHeaderField: "x-goog-api-key")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            return ["status": (response as? HTTPURLResponse)?.statusCode ?? 0, "text": String(decoding: data, as: UTF8.self)]
        } catch {
            throw EdithError(preferCellular ? "Gemini could not be reached. Turn on mobile data for EDITH." : "Gemini could not be reached.")
        }
    }

    private static func cellular(path: String, body: Data, key: String) async throws -> [String: Any] {
        let options = NWParameters(tls: NWProtocolTLS.Options(), tcp: NWProtocolTCP.Options())
        options.requiredInterfaceType = .cellular
        let connection = NWConnection(host: NWEndpoint.Host(host), port: 443, using: options)
        let head = "POST \(path) HTTP/1.1\r\nHost: \(host)\r\nContent-Type: application/json\r\nx-goog-api-key: \(key)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        let request = Request(connection: connection, bytes: Data(head.utf8) + body)
        return try await withCheckedThrowingContinuation { request.run($0) }
    }

    /// All its work happens on one queue, and it answers exactly once.
    private final class Request {
        private let connection: NWConnection, bytes: Data
        private let queue = DispatchQueue(label: "edith.gemini")
        private var received = Data(), answer: CheckedContinuation<[String: Any], Error>?

        init(connection: NWConnection, bytes: Data) { self.connection = connection; self.bytes = bytes }

        func run(_ continuation: CheckedContinuation<[String: Any], Error>) {
            queue.async { [self] in
                answer = continuation
                connection.stateUpdateHandler = { [self] state in
                    switch state {
                    case .ready: send()
                    case .failed: finish(nil)
                    default: break
                    }
                }
                connection.start(queue: queue)
                queue.asyncAfter(deadline: .now() + 6) { [self] in if connection.state != .ready { finish(nil) } }
                queue.asyncAfter(deadline: .now() + 25) { [self] in finish(nil) }
            }
        }

        private func send() {
            connection.send(content: bytes, completion: .contentProcessed { [self] error in if error != nil { finish(nil) } })
            receive()
        }

        private func receive() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [self] data, _, done, error in
                if let data { received.append(data) }
                if done || error != nil || received.count > 4_000_000 { finish(HTTPAnswer.parse(received)) } else if answer != nil { receive() }
            }
        }

        private func finish(_ result: (status: Int, body: Data)?) {
            guard let answer else { return }
            self.answer = nil
            connection.stateUpdateHandler = nil
            connection.cancel()
            if let result { answer.resume(returning: ["status": result.status, "text": String(decoding: result.body, as: UTF8.self)]) }
            else { answer.resume(throwing: EdithError("No mobile data")) }
        }
    }
}

enum HTTPAnswer {
    static func parse(_ data: Data) -> (status: Int, body: Data)? {
        guard let split = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let head = String(decoding: data[..<split.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let words = head[0].split(separator: " ")
        guard words.count > 1, let status = Int(words[1]) else { return nil }
        let body = Data(data[split.upperBound...])
        if let line = head.first(where: { $0.lowercased().hasPrefix("content-length:") }), let size = Int(line.dropFirst(15).trimmingCharacters(in: .whitespaces)) {
            return body.count >= size ? (status: status, body: Data(body.prefix(size))) : nil
        }
        guard head.contains(where: { $0.lowercased().hasPrefix("transfer-encoding:") && $0.lowercased().contains("chunked") }) else { return (status: status, body: body) }
        guard let joined = joinChunks([UInt8](body)) else { return nil }
        return (status: status, body: joined)
    }

    private static func joinChunks(_ bytes: [UInt8]) -> Data? {
        var out = Data(), i = 0
        while true {
            guard let end = bytes[i...].firstIndex(of: 13), end + 1 < bytes.count,
                  let size = Int(String(decoding: bytes[i..<end], as: UTF8.self).prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces), radix: 16), size >= 0 else { return nil }
            if size == 0 { return out }
            let start = end + 2
            guard start + size + 2 <= bytes.count else { return nil }
            out.append(contentsOf: bytes[start..<(start + size)])
            i = start + size + 2
        }
    }
}
