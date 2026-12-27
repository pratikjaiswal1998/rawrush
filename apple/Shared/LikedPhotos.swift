import Foundation

/// The photos the user liked, from any folder: one small JSON file each
/// (`{fileName, fileSize, likedAt, path}`), named like the photo's save file
/// (`<name> [<size>]`), next to the saves in Documents › RawRush likes. The
/// page's `rawRushSaves` messages `likeList`, `likePut`, `likeRemove` and
/// `likeFile` (src/state/likes-store.ts) go through here, on EditSaves' queue.
struct LikedPhotos {
    let folder: URL
    /// The photo a recorded `path` is, or nil if it isn't there any more.
    let resolve: (String) -> URL?
    /// Serves a photo to the page for a moment; answers its address.
    let lend: (URL) -> String

    /// `paths`: where the photos handed to the page are, by save name.
    func handle(_ op: String, _ body: [String: Any], paths: [String: String]) throws -> Any {
        let fm = FileManager.default
        switch op {
        case "likeList":
            return SavedFiles.newest(.max, in: folder)
        case "likePut":
            guard let json = body["json"] as? String,
                  var like = (try JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
                  let name = body["file"] as? String else { throw CocoaError(.coderInvalidValue) }
            if let path = paths[name] { like["path"] = path }
            return try write(like, named: name)
        case "likeRemove":
            let url = try SavedFiles.url(named: body["file"], in: folder)
            guard fm.fileExists(atPath: url.path) else { return false }
            try fm.removeItem(at: url)
            return true
        case "likeFile":
            guard let photo = (body["path"] as? String).flatMap(resolve) else { return NSNull() }
            return lend(photo)
        default:
            throw CocoaError(.featureUnsupported)
        }
    }

    private func write(_ like: [String: Any], named name: String) throws -> String {
        let url = try SavedFiles.url(named: name, in: folder)
        let data = try JSONSerialization.data(withJSONObject: like, options: [.prettyPrinted, .withoutEscapingSlashes])
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        return String(decoding: data, as: UTF8.self)
    }

    func contains(_ name: String) -> Bool {
        guard let url = try? SavedFiles.url(named: name, in: folder) else { return false }
        return FileManager.default.fileExists(atPath: url.path)
    }

    /// Where the liked photos are, as recorded.
    var paths: [String] {
        SavedFiles.newest(.max, in: folder).compactMap {
            ((try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any])?["path"] as? String
        }
    }

    /// A liked photo was opened from `path`: if it had moved, that's where it is now.
    func found(_ name: String, at path: String) {
        guard contains(name), let url = try? SavedFiles.url(named: name, in: folder), let data = try? Data(contentsOf: url),
              var like = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              (like["path"] as? String).flatMap(resolve) == nil else { return }
        like["path"] = path
        _ = try? write(like, named: name)
    }

    /// `<name> [<size in bytes>]`, how saves and likes tell photos apart.
    static func name(of photo: URL) -> String? {
        guard let size = try? photo.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return nil }
        return "\(photo.lastPathComponent) [\(size)]"
    }
}
