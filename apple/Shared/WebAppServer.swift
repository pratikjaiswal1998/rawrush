// RawRush — shared by the Mac and iPhone apps: serves the built web app
// (dist/) and the photo codec to the page over a custom URL scheme.

import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

let appScheme = "rawedit"
let appHost = "app"
let basePath = "/raw-editor/"  // must match vite `base`

// MARK: - Scheme handler (serves dist/ and files handed over from Finder)

final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    let root: URL
    private let lock = NSLock()
    private var externalFiles: [String: URL] = [:]
    private var externalOrder: [String] = []
    /// Shows the macOS share menu for a saved photo at a rect in the page
    /// (CSS pixels). Set by the window controller; main thread.
    var onShare: ((URL, CGRect) -> Void)?

    init(root: URL) { self.root = root }

    func registerExternal(_ url: URL) -> String {
        let token = UUID().uuidString
        lock.lock()
        externalFiles[token] = url
        // Browsing registers a file per arrow press, and the page skips the
        // ones a newer press supersedes, so they're never fetched (which is
        // what removes a token): keep only the newest few.
        externalOrder.append(token)
        while externalOrder.count > 32 { externalFiles.removeValue(forKey: externalOrder.removeFirst()) }
        lock.unlock()
        return token
    }

    /// A file registered above. Kept after the page fetches it, so the app
    /// can decode it from disk again (the HDR switch): /__decode?src=<token>.
    private func externalFile(_ token: String) -> URL? {
        lock.lock(); defer { lock.unlock() }
        return externalFiles[token]
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let path = url.path
        if task.request.httpMethod == "POST", ["/__decode", "/__encode-hdr", "/__encode-video"].contains(path) {
            serveCodec(task, url: url)
            return
        }
        if task.request.httpMethod == "POST", path == "/__share" {
            serveShare(task, url: url)
            return
        }

        var fileURL: URL?
        if path.hasPrefix("/__external/") {
            fileURL = externalFile(String(path.dropFirst("/__external/".count)))
        } else {
            var rel = path.hasPrefix(basePath) ? String(path.dropFirst(basePath.count)) : String(path.drop(while: { $0 == "/" }))
            if rel.isEmpty || rel.hasSuffix("/") { rel += "index.html" }
            let candidate = root.appendingPathComponent(rel).standardizedFileURL
            if candidate.path.hasPrefix(root.standardizedFileURL.path) { fileURL = candidate }
        }

        guard let fileURL, let data = try? Data(contentsOf: fileURL, options: .mappedIfSafe) else {
            let resp = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!
            task.didReceive(resp)
            task.didFinish()
            return
        }
        let mime = UTType(filenameExtension: fileURL.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        let jsMime = ["js", "mjs"].contains(fileURL.pathExtension) ? "text/javascript" : mime
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": jsMime,
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-cache",
        ])!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }

    // Decode / encode requests still working on PhotoCodec's queue. A task
    // WebKit stopped (reload, navigation) must not be answered. Main thread only.
    private var running = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        running.remove(ObjectIdentifier(task))
    }

    /// POST /__decode?name=<file name>&hdr=0|1 with a photo's bytes: answers
    /// its pixels (see PhotoCodec.decode) with the size and HDR facts in
    /// X- headers. POST /__encode-hdr?w=&h=&quality= with linear RGBA half
    /// floats: answers an HDR JPEG (gain map). POST
    /// /__encode-video?w=&h=&hdr=0|1&codec=dolby|hevc|h264&vw=&vh=&px=&py=&pw=
    /// &seconds=&blur=0|1 with the photo's pixels: answers a video (see
    /// VideoEncoder).
    private func serveCodec(_ task: WKURLSchemeTask, url: URL) {
        let id = ObjectIdentifier(task)
        running.insert(id)
        let request = task.request
        var query: [String: String] = [:]
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.forEach { query[$0.name] = $0.value ?? "" }
        let path = url.path
        // A photo the app served (?src=<token>) is read from disk; otherwise
        // the request carries the bytes.
        let source = query["src"].map { self.externalFile($0) }
        PhotoCodec.queue.async {
            let result = Result { () throws -> (Data, [String: String]) in
                let body: Data
                if let source {
                    guard let file = source else { throw PhotoCodec.Failure.gone }
                    body = try Data(contentsOf: file, options: .mappedIfSafe)
                } else {
                    body = request.httpBody ?? request.httpBodyStream.map(Self.readAll) ?? Data()
                }
                if path == "/__decode" {
                    let d = try PhotoCodec.decode(body, fileName: query["name"] ?? "", hdr: query["hdr"] == "1")
                    return (d.pixels, [
                        "Content-Type": "application/octet-stream",
                        "X-Width": "\(d.width)", "X-Height": "\(d.height)", "X-Orientation": "\(d.orientation)",
                        "X-HDR-Available": d.hdrAvailable ? "1" : "0", "X-HDR": d.hdr ? "1" : "0", "X-Peak": "\(d.peak)",
                    ])
                }
                func int(_ key: String) -> Int { Int(query[key] ?? "") ?? 0 }
                if path == "/__encode-video" {
                    func number(_ key: String) -> Double { Double(query[key] ?? "") ?? 0 }
                    guard let codec = VideoEncoder.Codec(rawValue: query["codec"] ?? "") else {
                        throw PhotoCodec.Failure("RawRush can’t make this kind of video.")
                    }
                    let video = try VideoEncoder.encode(
                        body, width: int("w"), height: int("h"), hdr: query["hdr"] == "1",
                        options: .init(codec: codec, width: int("vw"), height: int("vh"),
                                       photoX: number("px"), photoY: number("py"), photoWidth: number("pw"),
                                       seconds: number("seconds"), blurBackground: query["blur"] == "1"))
                    return (video, ["Content-Type": "video/mp4"])
                }
                let (jpeg, hdr) = try PhotoCodec.encodeHDRJPEG(
                    body, width: Int(query["w"] ?? "") ?? 0, height: Int(query["h"] ?? "") ?? 0,
                    quality: Double(query["quality"] ?? "") ?? 0.92)
                return (jpeg, ["Content-Type": "image/jpeg", "X-HDR": hdr ? "1" : "0"])
            }
            DispatchQueue.main.async {
                guard self.running.remove(id) != nil else { return }
                switch result {
                case .success(let (data, headers)):
                    var fields = headers
                    fields["Content-Length"] = "\(data.count)"
                    fields["Cache-Control"] = "no-store"
                    task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: fields)!)
                    task.didReceive(data)
                case .failure(let error):
                    let text = Data(error.localizedDescription.utf8)
                    let status = (error as? PhotoCodec.Failure) == .gone ? 404 : 422
                    task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [
                        "Content-Type": "text/plain; charset=utf-8", "Content-Length": "\(text.count)",
                    ])!)
                    task.didReceive(text)
                }
                task.didFinish()
            }
        }
    }

    /// POST /__share?name=&x=&y=&w=&h= with a JPEG (the photo with its edits):
    /// saves it as a temporary file and shows the macOS share menu at that
    /// rect, the page's Share button.
    private func serveShare(_ task: WKURLSchemeTask, url: URL) {
        let id = ObjectIdentifier(task)
        running.insert(id)
        let request = task.request
        var query: [String: String] = [:]
        URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.forEach { query[$0.name] = $0.value ?? "" }
        func number(_ key: String) -> Double { Double(query[key] ?? "") ?? 0 }
        let rect = CGRect(x: number("x"), y: number("y"), width: number("w"), height: number("h"))
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { () throws -> URL in
                let body = request.httpBody ?? request.httpBodyStream.map(Self.readAll) ?? Data()
                return try ShareFiles.save(body, named: query["name"] ?? "")
            }
            DispatchQueue.main.async {
                guard self.running.remove(id) != nil else { return }
                var status = 200, text = "ok"
                switch result {
                case .success(let file): self.onShare?(file, rect)
                case .failure(let error): (status, text) = (422, error.localizedDescription)
                }
                let data = Data(text.utf8)
                task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [
                    "Content-Type": "text/plain; charset=utf-8", "Content-Length": "\(data.count)", "Cache-Control": "no-store",
                ])!)
                task.didReceive(data)
                task.didFinish()
            }
        }
    }

    private static func readAll(_ stream: InputStream) -> Data {
        var data = Data()
        var chunk = [UInt8](repeating: 0, count: 1 << 20)
        stream.open()
        defer { stream.close() }
        while true {
            let n = stream.read(&chunk, maxLength: chunk.count)
            if n <= 0 { break }
            data.append(chunk, count: n)
        }
        return data
    }
}

/// Forwards `webkit.messageHandlers.<name>.postMessage(...)` without the web
/// view's content controller retaining the window controller.
final class ScriptMessageRelay: NSObject, WKScriptMessageHandler {
    private let onMessage: (Any) -> Void
    init(_ onMessage: @escaping (Any) -> Void) { self.onMessage = onMessage }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        onMessage(message.body)
    }
}
