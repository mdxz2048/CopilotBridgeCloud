import Foundation

struct RemoteProject: Decodable, Hashable, Identifiable { let id: String; let name: String }
struct Terminal: Decodable, Hashable, Identifiable {
    let terminalId: String
    let device: String
    let online: Bool
    let ready: Bool
    let files: Bool?
    let composer: Bool?
    let launch: String?
    let projects: [RemoteProject]
    var id: String { terminalId }
}
struct Workspace: Decodable { let terminals: [Terminal] }
struct Pair: Decodable { let state: String?; let comparison: String? }
struct ThreadSummary: Decodable, Identifiable {
    let id: String
    let title: String
    let updatedAt: Double?
    let running: Bool?
}
struct Conversation: Decodable {
    struct Message: Decodable, Identifiable {
        let id: String
        let role: String
        let text: String
        let files: [String]?
        let image: String?
    }
    let messages: [Message]
    let running: Bool
}
struct RemoteModel: Decodable, Identifiable {
    let model: String
    let name: String
    let defaultEffort: String
    let efforts: [String]
    var id: String { model }
}
struct Target: Hashable, Identifiable {
    let terminal: Terminal
    let project: RemoteProject
    var id: String { terminal.id + ":" + project.id }
}
struct FileEntry: Decodable, Identifiable {
    let name: String
    let directory: Bool
    var id: String { name }
}
struct RemoteFailure: LocalizedError {
    let code: Int
    let message: String
    var errorDescription: String? { message }
}

final class Remote: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let live = Remote()
    static let origin = URL(string: "https://ai.mddxz.top")!
    static let updates = URL(string: "https://app.mddxz.top/bridge-ios/source.json")!
    static let maxFileSize = 100 * 1024 * 1024
    private let blockSize = 524_288
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 20
        configuration.httpAdditionalHeaders = ["User-Agent": "CopilotBridge iPhone"]
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }()

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func pairingCode(_ input: String) throws -> String {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: value), parts.scheme == "https",
              parts.host == origin.host, parts.port == nil, parts.user == nil, parts.password == nil,
              parts.path == "/remote", let fragment = parts.fragment, fragment.hasPrefix("pair=") else {
            throw RemoteFailure(code: 0, message: "请扫描 Copilot Bridge 远程功能里的配对码。")
        }
        let code = String(fragment.dropFirst(5))
        guard code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
            throw RemoteFailure(code: 0, message: "配对链接格式有误，请重新扫码。")
        }
        return code
    }

    func request<T: Decodable>(_ path: String, _ body: [String: Any]? = nil) async throws -> T {
        let url = URL(string: Self.origin.absoluteString + "/api/v1/remote" + path)!
        var request = URLRequest(url: url)
        if let body {
            request.httpMethod = "POST"
            request.setValue(Self.origin.absoluteString, forHTTPHeaderField: "Origin")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let error = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let details = error?["error"] as? [String: Any]
            throw RemoteFailure(code: status, message: details?["message"] as? String ?? "远程连接暂不可用（\(status)）。")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
    private struct Envelope<T: Decodable>: Decodable { let data: T }
    struct Acknowledgement: Decodable {}
    func command<T: Decodable>(_ terminal: Terminal, _ project: RemoteProject? = nil,
                                _ body: [String: Any]) async throws -> T {
        var payload = body
        if let project { payload["projectId"] = project.id }
        let result: Envelope<T> = try await request("/workspace/command?terminalId=" + terminal.id, payload)
        return result.data
    }
    func command<T: Decodable>(_ target: Target, _ body: [String: Any]) async throws -> T {
        try await command(target.terminal, target.project, body)
    }

    func upload(_ url: URL, to target: Target, progress: (Double) -> Void) async throws -> String {
        struct Block: Decodable { let offset: Int; let path: String? }
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let file = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        let size = file.fileSize ?? 0
        guard file.isRegularFile == true, (1...Self.maxFileSize).contains(size) else {
            throw RemoteFailure(code: 0, message: "请选择 100 MB 以内的非空文件。")
        }
        let stream = try FileHandle(forReadingFrom: url)
        defer { try? stream.close() }
        let id = UUID().uuidString
        var offset = 0
        while offset < size {
            try Task.checkCancellation()
            let count = min(blockSize, size - offset)
            let data = try stream.read(upToCount: count) ?? Data()
            guard data.count == count else { break }
            let block: Block = try await command(target, ["kind": "upload", "uploadId": id, "name": url.lastPathComponent,
                "size": size, "offset": offset, "data": data.base64EncodedString()])
            guard block.offset == offset + count else { break }
            offset = block.offset
            progress(Double(offset) / Double(size))
            if offset == size, let path = block.path { return path }
        }
        throw RemoteFailure(code: 0, message: "上传未完成，请重试。")
    }

    func download(_ path: String, from target: Target, progress: (Double) -> Void) async throws -> URL {
        struct Block: Decodable { let size: Int; let stamp: Double; let data: String }
        let name = URL(fileURLWithPath: path).lastPathComponent
        guard !name.isEmpty, name != ".", name != "..", name != "/" else {
            throw RemoteFailure(code: 0, message: "文件名无效。")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                 attributes: [.protectionKey: FileProtectionType.complete])
        let url = directory.appendingPathComponent(name)
        FileManager.default.createFile(atPath: url.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
        var finished = false
        defer { if !finished { try? FileManager.default.removeItem(at: directory) } }
        let stream = try FileHandle(forWritingTo: url)
        defer { try? stream.close() }
        var offset = 0
        var size = 0
        var stamp = 0.0
        repeat {
            try Task.checkCancellation()
            let block: Block = try await command(target, ["kind": "download", "path": path, "offset": offset, "stamp": stamp])
            guard (0...Self.maxFileSize).contains(block.size), offset <= block.size,
                  offset == 0 || (block.size == size && block.stamp == stamp),
                  let data = Data(base64Encoded: block.data),
                  data.count == min(blockSize, block.size - offset) else {
                throw RemoteFailure(code: 0, message: "文件传输中发生变化，请重试。")
            }
            size = block.size
            stamp = block.stamp
            try stream.write(contentsOf: data)
            offset += data.count
            progress(size == 0 ? 1 : Double(offset) / Double(size))
        } while offset < size
        finished = true
        return url
    }
}
