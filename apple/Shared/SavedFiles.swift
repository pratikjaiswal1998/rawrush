import Foundation

/// The JSON files the page keeps through the app: each photo's edits and each
/// settings preset (the page's `rawRushSaves` messages).
enum SavedFiles {
    /// `<folder>/<name>.json`, with the name made safe for a file name.
    static func url(named name: Any?, in folder: URL) throws -> URL {
        guard var name = name as? String, !name.isEmpty else { throw CocoaError(.fileNoSuchFile) }
        name = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        while name.hasPrefix(".") { name.removeFirst() }
        while name.utf8.count > 240 { name.removeLast() }
        return folder.appendingPathComponent(name + ".json")
    }

    /// The JSON files in `folder` changed last, newest first.
    static func newest(_ limit: Int, in folder: URL) -> [String] {
        let key = URLResourceKey.contentModificationDateKey
        guard let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [key],
                                                                      options: [.skipsHiddenFiles]) else { return [] }
        let dated = urls.filter { $0.pathExtension == "json" }.map {
            ($0, (try? $0.resourceValues(forKeys: [key]).contentModificationDate) ?? .distantPast)
        }
        return dated.sorted { $0.1 > $1.1 }.prefix(limit).compactMap { try? String(contentsOf: $0.0, encoding: .utf8) }
    }

    /// Every preset's JSON; the page sorts them. The file's name is the
    /// preset's name, also for files added by hand.
    static func presets(in folder: URL) -> [String] {
        guard let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil,
                                                                      options: [.skipsHiddenFiles]) else { return [] }
        return urls.filter { $0.pathExtension.lowercased() == "json" }.compactMap { url in
            guard let json = try? Data(contentsOf: url),
                  var object = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] else { return nil }
            object["name"] = url.deletingPathExtension().lastPathComponent
            return (try? JSONSerialization.data(withJSONObject: object)).map { String(decoding: $0, as: UTF8.self) }
        }
    }

    /// Saves a preset; answers the name it got.
    static func putPreset(_ body: [String: Any], in folder: URL) throws -> String {
        let url = try url(named: body["file"], in: folder)
        guard let json = body["json"] as? String else { throw CocoaError(.coderInvalidValue) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(json.utf8).write(to: url, options: .atomic)
        return url.deletingPathExtension().lastPathComponent
    }
}
