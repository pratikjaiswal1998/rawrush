import Foundation
import WebKit

/// Each photo's edits as a small JSON file in Documents › RawRush saves, as
/// in the Mac app (the page's `rawRushSaves` messages: src/utils/recent-files.ts).
/// Each save also records where the app's copy of the photo is (`path`,
/// relative to PhotoImports.folder, which moves when iOS updates the app),
/// so Recent opens the photo again with its edits. Settings presets
/// (src/utils/presets.ts) are in Documents › RawRush presets, the same files
/// as on the Mac.
final class EditSaves: NSObject, WKScriptMessageHandlerWithReply {
    static let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("RawRush saves", isDirectory: true)
    private static let presetsFolder = folder.deletingLastPathComponent()
        .appendingPathComponent("RawRush presets", isDirectory: true)
    static let likesFolder = folder.deletingLastPathComponent()
        .appendingPathComponent("RawRush likes", isDirectory: true)
    private let queue = DispatchQueue(label: "RawRush.EditSaves")
    private let likes: LikedPhotos
    /// Recent asked for a photo: the app's copy, or nil if it's gone.
    private let onOpen: (URL?) -> Void
    /// Photos handed to the page, by save name (`<name> [<size>]`).
    private var photoPaths: [String: String] = [:]

    init(onOpen: @escaping (URL?) -> Void, lend: @escaping (URL) -> String) {
        self.onOpen = onOpen
        likes = LikedPhotos(folder: Self.likesFolder, resolve: PhotoImports.resolve, lend: lend)
    }

    /// Where each liked photo's copy is (in PhotoImports.folder).
    static func likedCopies() -> [String] {
        LikedPhotos(folder: likesFolder, resolve: PhotoImports.resolve, lend: { _ in "" }).paths
    }

    /// Where each saved photo's copy is (in PhotoImports.folder), opened or edited last first.
    static func savedCopies() -> [String] {
        SavedFiles.newest(.max, in: folder).compactMap {
            ((try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any])?["path"] as? String
        }
    }

    /// Remembers which copy a photo the page is about to open is.
    func notePhoto(_ url: URL) {
        queue.async {
            guard let name = LikedPhotos.name(of: url), let relative = PhotoImports.relativePath(of: url) else { return }
            self.photoPaths[name] = relative
            self.likes.found(name, at: relative)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else {
            replyHandler(nil, "Bad message"); return
        }
        queue.async {
            do {
                let reply = try self.handle(op, body)
                DispatchQueue.main.async { replyHandler(reply, nil) }
            } catch {
                DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
            }
        }
    }

    private static func json(_ json: String, withPath path: String) -> String {
        guard var object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
              object["path"] as? String != path else { return json }
        object["path"] = path
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .withoutEscapingSlashes])
        else { return json }
        return String(decoding: data, as: UTF8.self)
    }

    private func handle(_ op: String, _ body: [String: Any]) throws -> Any {
        let fm = FileManager.default
        switch op {
        case "get":
            let url = try SavedFiles.url(named: body["file"], in: Self.folder)
            guard fm.fileExists(atPath: url.path) else { return NSNull() }
            return try String(contentsOf: url, encoding: .utf8)
        case "put":
            let url = try SavedFiles.url(named: body["file"], in: Self.folder)
            guard var json = body["json"] as? String else { throw CocoaError(.coderInvalidValue) }
            if body["ifAbsent"] as? Bool == true, fm.fileExists(atPath: url.path) { return false }
            if let file = body["file"] as? String, let path = photoPaths[file] { json = Self.json(json, withPath: path) }
            try fm.createDirectory(at: Self.folder, withIntermediateDirectories: true)
            try Data(json.utf8).write(to: url, options: .atomic)
            if let ms = (body["modified"] as? NSNumber)?.doubleValue {
                try? fm.setAttributes([.modificationDate: Date(timeIntervalSince1970: ms / 1000)], ofItemAtPath: url.path)
            }
            return true
        case "delete", "trash":
            let url = try SavedFiles.url(named: body["file"], in: Self.folder)
            guard fm.fileExists(atPath: url.path) else { return false }
            try fm.removeItem(at: url)
            return true
        case "open":
            let path = body["path"] as? String ?? ""
            let url = PhotoImports.resolve(path)
            DispatchQueue.main.async { self.onOpen(url) }
            return url != nil
        case "recent":
            return SavedFiles.newest((body["limit"] as? NSNumber)?.intValue ?? 10, in: Self.folder)
        case "presetList":
            return SavedFiles.presets(in: Self.presetsFolder)
        case "presetPut":
            return try SavedFiles.putPreset(body, in: Self.presetsFolder)
        case "presetTrash":
            let url = try SavedFiles.url(named: body["file"], in: Self.presetsFolder)
            guard fm.fileExists(atPath: url.path) else { return false }
            try fm.removeItem(at: url)
            return true
        default:
            return try likes.handle(op, body, paths: photoPaths)
        }
    }
}
