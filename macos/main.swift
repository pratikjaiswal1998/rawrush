// RawRush — native macOS wrapper.
// Hosts the built web app (dist/) in a WKWebView, served from inside the app
// bundle through a custom URL scheme so module workers, IndexedDB and
// sessionStorage get a stable origin. Adds what a browser tab would give:
// file open panel, downloads (Save panel), alert/confirm, "Open With"
// from Finder for DNG/JPEG/etc., and arrow keys to step through the photo's folder.

import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import ImageIO
import UniformTypeIdentifiers
import WebKit

// MARK: - Folder browsing (arrow keys)

/// Steps through the image files in the current photo's folder, in Finder's
/// name order. Its state lives on a serial queue, so quick key presses resolve
/// in order and reading a big (or permission-gated) folder never blocks the UI.
final class FolderBrowser {
    enum Outcome { case file(URL), end, unreadable(folder: URL, Error) }

    private let queue = DispatchQueue(label: "RAWEditor.FolderBrowser")
    private var current: URL?
    // A list to step through instead of the folder, while the current photo is
    // in it: the one the photo was opened from, or all liked photos.
    private var list: [URL] = []
    private var likedList: [URL]?

    /// `list`: the photos of the list it was opened from, in that list's order.
    func setCurrent(_ url: URL, list: [URL] = []) { queue.async { self.current = url; self.list = list } }
    func setList(_ list: [URL]) { queue.async { self.list = list } }
    /// With "Liked only" and liked photos sorted by name: those, in that order.
    func setLikedList(_ list: [URL]?) { queue.async { self.likedList = list } }

    /// The current photo may have been renamed: go on from its new name.
    func renamed(_ old: URL, to new: URL) {
        let same = { (url: URL) in url.standardizedFileURL == old.standardizedFileURL }
        queue.async {
            if self.current.map(same) == true { self.current = new }
            self.list = self.list.map { same($0) ? new : $0 }
        }
    }

    /// The current photo is now `copy`, which comes right after `photo` in the list.
    func duplicated(_ photo: URL, as copy: URL) {
        queue.async {
            if let at = self.list.firstIndex(where: { $0.standardizedFileURL == photo.standardizedFileURL }) {
                self.list.insert(copy, at: at + 1)
            }
            self.current = copy
        }
    }

    /// The file `step` (±1) away from the last one, or `.end` past either end
    /// of the folder (or with nothing open). Calls back on the main queue.
    /// `where`: skips the files it's false for (only liked photos).
    func step(_ step: Int, where wanted: ((URL) -> Bool)? = nil, completion: @escaping (Outcome) -> Void) {
        queue.async {
            let outcome = self.resolve(step, wanted)
            DispatchQueue.main.async { completion(outcome) }
        }
    }

    /// `photo` was deleted: the next file, or the previous one if it was the
    /// last. Doesn't call back if the arrow keys have already moved on.
    func leave(_ photo: URL, where wanted: @escaping (URL) -> Bool, completion: @escaping (Outcome) -> Void) {
        queue.async {
            guard self.current?.path == photo.path else { return }
            var outcome = self.resolve(1, wanted)
            if case .end = outcome { outcome = self.resolve(-1, wanted) }
            DispatchQueue.main.async { completion(outcome) }
        }
    }

    private func resolve(_ step: Int, _ wanted: ((URL) -> Bool)?) -> Outcome {
        guard let current else { return .end }
        let list = likedList ?? self.list
        if let at = list.firstIndex(where: { $0.standardizedFileURL == current.standardizedFileURL }) {
            // Files that are gone (moved, trashed, on an unplugged disk) are skipped.
            var next = at + step
            while list.indices.contains(next) {
                let url = list[next]
                if FileManager.default.isReadableFile(atPath: url.path), wanted?(url) ?? true {
                    self.current = url
                    return .file(url)
                }
                next += step
            }
            return .end
        }
        let folder = current.deletingLastPathComponent()
        let names: [String]
        do {
            names = try FileManager.default
                .contentsOfDirectory(at: folder, includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles])
                .filter { PhotoFormats.extensions.contains($0.pathExtension.lowercased())
                    && (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true }
                .map(\.lastPathComponent)
        } catch {
            return .unreadable(folder: folder, error)
        }
        // Nearest name after (or before) the current one, so this still works
        // if the current file was renamed or deleted meanwhile.
        let name = current.lastPathComponent
        let before = { (a: String, b: String) in a.localizedStandardCompare(b) == .orderedAscending }
        let there = names.filter { step > 0 ? before(name, $0) : before($0, name) }
            .filter { wanted?(folder.appendingPathComponent($0)) ?? true }
        let target = step > 0 ? there.min(by: before) : there.max(by: before)
        guard let target else { return .end }
        let url = folder.appendingPathComponent(target)
        self.current = url
        return .file(url)
    }
}

// MARK: - Photos removed from RawRush

/// Photos removed from RawRush whose files stay in their folder: the arrow keys
/// skip them. Opening one again (from Finder, Open…) brings it back.
final class RemovedPhotos {
    private let file: URL
    private let lock = NSLock()
    private var keys: Set<String>

    init(file: URL) {
        self.file = file
        keys = (try? JSONDecoder().decode(Set<String>.self, from: Data(contentsOf: file))) ?? []
    }

    /// Where it is and its size, so another photo saved there later still shows.
    private static func key(_ url: URL) -> String {
        "\(url.deletingLastPathComponent().path)/\(LikedPhotos.name(of: url) ?? url.lastPathComponent)"
    }

    func contains(_ url: URL) -> Bool { lock.withLock { !keys.isEmpty && keys.contains(Self.key(url)) } }

    func add(_ url: URL) throws { try change { $0.insert(Self.key(url)) } }

    func restore(_ url: URL) { if contains(url) { try? change { $0.remove(Self.key(url)) } } }

    private func change(_ body: (inout Set<String>) -> Void) throws {
        try lock.withLock {
            var new = keys
            body(&new)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(new).write(to: file, options: .atomic)
            keys = new
        }
    }
}

// MARK: - Saved edits (Documents › RawRush saves)

/// Each photo's edits live in a small JSON file in ~/Documents/RawRush saves,
/// named after the photo and its size (recent-files.ts picks the names). The
/// page calls `webkit.messageHandlers.rawRushSaves.postMessage({op, ...})`,
/// which returns a promise. Test hook: `--saves-dir <folder>` saves elsewhere.
final class EditSaves: NSObject, WKScriptMessageHandlerWithReply {
    static let folder: URL = {
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "--saves-dir"), i + 1 < args.count {
            return URL(fileURLWithPath: args[i + 1], isDirectory: true)
        }
        return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RawRush saves", isDirectory: true)
    }()
    /// Saved settings presets (presets.ts), one `<name>.json` each, next to the
    /// saves: Documents › RawRush presets (with `--saves-dir`, its Presets folder).
    static let presetsFolder: URL = {
        if CommandLine.arguments.contains("--saves-dir") {
            return folder.appendingPathComponent("Presets", isDirectory: true)
        }
        return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RawRush presets", isDirectory: true)
    }()
    /// Liked photos (likes-store.ts), next to the saves: Documents › RawRush likes.
    private static let likesFolder: URL = {
        if CommandLine.arguments.contains("--saves-dir") {
            return folder.appendingPathComponent("Likes", isDirectory: true)
        }
        return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RawRush likes", isDirectory: true)
    }()
    /// Photos removed from RawRush only (with `--saves-dir`, in its Removed folder).
    let removed = RemovedPhotos(file: CommandLine.arguments.contains("--saves-dir")
        ? folder.appendingPathComponent("Removed/removed.json")
        : FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RawRush/removed.json"))
    /// D or the trash button: asks what to do with the photo ("remove", "trash" or "cancel").
    var onDeleteAsk: ((URL, @escaping (String) -> Void) -> Void)?
    /// The photo is gone from RawRush: show another.
    var onDeleted: ((URL) -> Void)?
    let likes: LikedPhotos
    private let queue = DispatchQueue(label: "RawRush.EditSaves")
    private let onWriteError: (Error) -> Void
    /// Recent asked to open a photo: its URL, and whether it's still there.
    private let onOpen: (URL, Bool, [URL]) -> Void
    /// Photos the app handed to the page, by save name (`<name> [<size>]`):
    /// a photo's save file records where it is, so Recent can open it again.
    private var photoPaths: [String: String] = [:]
    /// The page renamed a photo: its old and new URL.
    var onRename: ((URL, URL) -> Void)?
    /// The page duplicated a photo: its URL and the copy's, to open.
    var onDuplicate: ((URL, URL) -> Void)?
    init(onWriteError: @escaping (Error) -> Void, onOpen: @escaping (URL, Bool, [URL]) -> Void, lend: @escaping (URL) -> String) {
        likes = LikedPhotos(folder: Self.likesFolder, resolve: { path in
            path.hasPrefix("/") && FileManager.default.isReadableFile(atPath: path) ? URL(fileURLWithPath: path) : nil
        }, lend: lend)
        self.onWriteError = onWriteError
        self.onOpen = onOpen
    }

    func notePhoto(_ url: URL) {
        queue.async {
            guard let name = LikedPhotos.name(of: url) else { return }
            self.photoPaths[name] = url.path
            self.likes.found(name, at: url.path)
        }
    }

    /// The save's JSON with the photo's path in it (`path`).
    private static func json(_ json: String, withPath path: String) -> String {
        guard var object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
              object["path"] as? String != path else { return json }
        object["path"] = path
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .withoutEscapingSlashes])
        else { return json }
        return String(decoding: data, as: UTF8.self)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else {
            replyHandler(nil, "Bad message"); return
        }
        if op == "photoDeleteAsk" {
            queue.async {
                let photo = (body["file"] as? String).flatMap { self.photoPaths[$0] }.map { URL(fileURLWithPath: $0) }
                DispatchQueue.main.async {
                    guard let photo, let ask = self.onDeleteAsk else {
                        replyHandler(nil, "RawRush doesn’t know where its file is. Open it from Finder or with Open, then try again."); return
                    }
                    ask(photo) { replyHandler($0, nil) }
                }
            }
            return
        }
        queue.async {
            do {
                let reply = try self.handle(op, body)
                DispatchQueue.main.async { replyHandler(reply, nil) }
            } catch {
                DispatchQueue.main.async {
                    if op == "put" { self.onWriteError(error) }
                    replyHandler(nil, error.localizedDescription)
                }
            }
        }
    }

    private struct RenameError: LocalizedError { let errorDescription: String? }

    /// Renames a photo's file where it is: `file` is its save name, `path` where
    /// its save says it is (if it wasn't opened since launch), `to` the new name
    /// without the extension, which stays. Never replaces another file. Its
    /// edits and its like move along. Answers `{fileName, path}`.
    private func rename(_ body: [String: Any]) throws -> Any {
        let fm = FileManager.default
        guard let file = body["file"] as? String, let to = body["to"] as? String else { throw CocoaError(.coderInvalidValue) }
        guard let path = photoPaths[file] ?? (body["path"] as? String), path.hasPrefix("/"), fm.fileExists(atPath: path) else {
            throw RenameError(errorDescription: "RawRush can’t find this photo any more. Open it again, then rename it.")
        }
        let old = URL(fileURLWithPath: path)
        // Another photo may have taken this name since it was saved.
        guard LikedPhotos.name(of: old) == file else {
            throw RenameError(errorDescription: "The photo there has changed. Open it again, then rename it.")
        }
        let stem = to.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stem.isEmpty, !stem.hasPrefix("."), !stem.contains("/"), !stem.contains(":") else {
            throw RenameError(errorDescription: "A name can’t be empty, start with a period, or contain / or :.")
        }
        let name = old.pathExtension.isEmpty ? stem : "\(stem).\(old.pathExtension)"
        let new = old.deletingLastPathComponent().appendingPathComponent(name)
        // Only upper or lower case differs: on most disks that's the same file.
        let sameFile = (try? old.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier)
            .flatMap { id in (try? new.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier).map { id.isEqual($0) } } ?? false
        if renamex_np(old.path, new.path, sameFile ? 0 : UInt32(RENAME_EXCL)) != 0 {
            let code = errno
            if code == EEXIST { throw RenameError(errorDescription: "There’s already a “\(name)” in this folder.") }
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(code))
        }
        guard let newFile = LikedPhotos.name(of: new) else { throw CocoaError(.fileNoSuchFile) }
        photoPaths[file] = nil
        photoPaths[newFile] = new.path
        for folder in [Self.folder, likes.folder] {
            try moveRecord(in: folder, from: file, to: newFile, name: name, old: path, new: new.path)
        }
        DispatchQueue.main.async { self.onRename?(old, new) }
        return ["fileName": name, "path": new.path]
    }

    /// Copies a photo's file next to it ("x copy.jpg", as Finder names it), with
    /// its saved edits. Never replaces a file.
    private func duplicate(_ body: [String: Any]) throws -> Any {
        let fm = FileManager.default
        guard let file = body["file"] as? String else { throw CocoaError(.coderInvalidValue) }
        guard let path = photoPaths[file] ?? (body["path"] as? String), path.hasPrefix("/"), fm.fileExists(atPath: path) else {
            throw RenameError(errorDescription: "RawRush can’t find this photo any more. Open it again, then duplicate it.")
        }
        let photo = URL(fileURLWithPath: path)
        guard LikedPhotos.name(of: photo) == file else {
            throw RenameError(errorDescription: "The photo there has changed. Open it again, then duplicate it.")
        }
        // A copy of "x copy" is "x copy 2".
        let stem = photo.deletingPathExtension().lastPathComponent
            .replacingOccurrences(of: " copy( [0-9]+)?$", with: "", options: .regularExpression)
        var number = 1, copy: URL
        repeat {
            let name = stem + (number == 1 ? " copy" : " copy \(number)")
            copy = photo.deletingLastPathComponent()
                .appendingPathComponent(photo.pathExtension.isEmpty ? name : "\(name).\(photo.pathExtension)")
            number += 1
        } while fm.fileExists(atPath: copy.path)
        try fm.copyItem(at: photo, to: copy)
        do {
            guard let newFile = LikedPhotos.name(of: copy) else { throw CocoaError(.fileNoSuchFile) }
            let source = try SavedFiles.url(named: file, in: Self.folder), target = try SavedFiles.url(named: newFile, in: Self.folder)
            // Edits left from an earlier photo of that name and size go to the Trash.
            if fm.fileExists(atPath: target.path) { try fm.trashItem(at: target, resultingItemURL: nil) }
            if fm.fileExists(atPath: source.path) {
                guard var record = try JSONSerialization.jsonObject(with: Data(contentsOf: source)) as? [String: Any] else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                record["fileName"] = copy.lastPathComponent
                record["path"] = copy.path
                try JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .withoutEscapingSlashes])
                    .write(to: target, options: .atomic)
            }
        } catch {
            try? fm.removeItem(at: copy) // no copy without its edits
            throw error
        }
        removed.restore(copy)
        DispatchQueue.main.async { self.onDuplicate?(photo, copy) }
        return copy.lastPathComponent
    }

    /// A photo's save or like under its new name. If it was recorded for a copy
    /// of the photo somewhere else, that one keeps it too.
    private func moveRecord(in folder: URL, from file: String, to newFile: String, name: String, old: String, new: String) throws {
        let fm = FileManager.default
        let source = try SavedFiles.url(named: file, in: folder), target = try SavedFiles.url(named: newFile, in: folder)
        guard let data = try? Data(contentsOf: source),
              var record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let elsewhere = (record["path"] as? String).map { $0 != old && fm.fileExists(atPath: $0) } ?? false
        record["fileName"] = name
        record["path"] = new
        let json = try JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .withoutEscapingSlashes])
        // Edits left from an earlier photo of that name and size go to the Trash.
        let caseOnly = source.lastPathComponent.lowercased() == target.lastPathComponent.lowercased()
        if !caseOnly, fm.fileExists(atPath: target.path) { try fm.trashItem(at: target, resultingItemURL: nil) }
        if caseOnly { try fm.removeItem(at: source) }
        do { try json.write(to: target, options: .atomic) } catch {
            if caseOnly { try? data.write(to: source) } // as it was
            throw error
        }
        if !caseOnly, !elsewhere { try fm.removeItem(at: source) }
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
            if op == "trash" { try fm.trashItem(at: url, resultingItemURL: nil) } else { try fm.removeItem(at: url) }
            return true
        case "photoDelete":
            guard let name = body["file"] as? String, let path = photoPaths[name], let how = body["how"] as? String,
                  how == "trash" || how == "remove" else { throw CocoaError(.fileNoSuchFile) }
            let photo = URL(fileURLWithPath: path)
            if how == "trash" { try fm.trashItem(at: photo, resultingItemURL: nil) } else { try removed.add(photo) }
            // The photo is gone: its edits (to the Trash) and like go too, but
            // one that won't go mustn't look as if the photo is still there.
            let save = try SavedFiles.url(named: name, in: Self.folder)
            if fm.fileExists(atPath: save.path) { try? fm.trashItem(at: save, resultingItemURL: nil) }
            _ = try? likes.handle("likeRemove", ["file": name], paths: photoPaths)
            photoPaths[name] = nil
            DispatchQueue.main.async { self.onDeleted?(photo) }
            return true
        case "open":
            // Recent: open the photo where its save says it is, as if from Finder.
            guard let path = body["path"] as? String, path.hasPrefix("/") else { throw CocoaError(.fileNoSuchFile) }
            let found = fm.isReadableFile(atPath: path)
            let list = (body["list"] as? [String] ?? []).map { URL(fileURLWithPath: $0) }
            DispatchQueue.main.async { self.onOpen(URL(fileURLWithPath: path), found, list) }
            return found
        case "rename":
            return try rename(body)
        case "duplicate":
            return try duplicate(body)
        case "recent":
            // The most recently opened or edited, newest first.
            return SavedFiles.newest((body["limit"] as? NSNumber)?.intValue ?? 10, in: Self.folder)
        case "presetList":
            return SavedFiles.presets(in: Self.presetsFolder)
        case "presetPut":
            return try SavedFiles.putPreset(body, in: Self.presetsFolder)
        case "presetTrash":
            let url = try SavedFiles.url(named: body["file"], in: Self.presetsFolder)
            guard fm.fileExists(atPath: url.path) else { return false }
            try fm.trashItem(at: url, resultingItemURL: nil)
            return true
        case "presetReveal":
            try fm.createDirectory(at: Self.presetsFolder, withIntermediateDirectories: true)
            DispatchQueue.main.async { NSWorkspace.shared.open(Self.presetsFolder) }
            return true
        default:
            return try likes.handle(op, body, paths: photoPaths)
        }
    }
}

/// Test hook (snapshot JSON): each screen's current / potential EDR headroom,
/// the window's screen marked with *. Current headroom rises above 1 while
/// something on that screen shows HDR (EDR) content.
func edrReport(_ window: NSWindow) -> String {
    NSScreen.screens.map { s in
        (s == window.screen ? "*" : "") + "\(s.localizedName): \(s.maximumExtendedDynamicRangeColorComponentValue)/\(s.maximumPotentialExtendedDynamicRangeColorComponentValue)"
    }.joined(separator: "; ")
}

// MARK: - Web view

/// Tells the page what scrolls: fingers on a trackpad or Magic Mouse move the
/// photo, a mouse wheel zooms it. The page's wheel events look the same for both.
final class EditorWebView: WKWebView {
    private var scrollSource = ""

    override func scrollWheel(with event: NSEvent) {
        // Only fingers have phases (began, changed, ended, momentum).
        let source = !event.phase.isEmpty || !event.momentumPhase.isEmpty ? "fingers"
            : event.hasPreciseScrollingDeltas ? "smooth" : "wheel"
        if source != scrollSource {
            scrollSource = source
            evaluateJavaScript("window.__rawRushScroll = '\(source)'", completionHandler: nil)
        }
        super.scrollWheel(with: event)
    }

    /// A page that's loaded again has to be told again.
    func pageLoaded() { scrollSource = "" }
}

// MARK: - Window controller

final class EditorWindowController: NSWindowController, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    let webView: EditorWebView
    let schemeHandler: BundleSchemeHandler
    let browser = FolderBrowser()
    private var pageLoaded = false
    private var pendingLoads: [(url: URL, browse: Bool, viewer: Bool)] = []
    private var reportedFolders: Set<String> = []
    private var reportedSaveError = false
    /// While the page shows a message (JS alert): handles an arrow key.
    private var alertArrowKey: ((NSEvent) -> Bool)?

    init(distRoot: URL, startInViewer: Bool = false) {
        schemeHandler = BundleSchemeHandler(root: distRoot)
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(schemeHandler, forURLScheme: appScheme)
        config.websiteDataStore = .default()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        // Test runs (--snapshot) keep running while the window is hidden, as
        // when the screen locks: by default WebKit suspends a hidden page.
        if CommandLine.arguments.contains("--snapshot") { config.preferences.inactiveSchedulingPolicy = .none }
        webView = EditorWebView(frame: .zero, configuration: config)
        webView.isInspectable = true

        // A real title bar (not full-size content): the traffic lights get their
        // own strip instead of sitting on top of the web toolbar's Open button,
        // and the window can be dragged / double-click-zoomed by it. It's
        // transparent over a background matching the toolbar (--bg-secondary),
        // so it reads as one dark header.
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        window.title = "RawRush"
        window.titlebarAppearsTransparent = true
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(srgbRed: 0x1E / 255, green: 0x1E / 255, blue: 0x21 / 255, alpha: 1)
        window.minSize = NSSize(width: 800, height: 560)
        window.contentView = webView
        window.collectionBehavior.insert(.fullScreenPrimary)
        super.init(window: window)
        placeWindow(window)
        schemeHandler.onShare = { [weak self] files, rect in self?.share(files, from: rect) }

        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        // Arrow keys in the page ask for the previous (-1) / next (1) photo.
        webView.configuration.userContentController.add(ScriptMessageRelay { [weak self] body in
            guard let self, let body = body as? [String: Any] else { return }
            let list = (body["list"] as? [String])?.map { URL(fileURLWithPath: $0) }
            guard let step = (body["step"] as? NSNumber)?.intValue, step != 0 else { self.browser.setList(list ?? []); return }
            self.likedOnly = body["likedOnly"] as? Bool ?? false
            self.browser.setLikedList(self.likedOnly ? list : nil)
            self.browse(step > 0 ? 1 : -1)
        }, name: "rawEditorBrowse")
        let handler = schemeHandler
        let saves = EditSaves(onWriteError: { [weak self] error in self?.reportSaveError(error) },
                              onOpen: { [weak self] url, found, list in self?.reopen(url, found: found, list: list) },
                              lend: { handler.lend($0) })
        self.saves = saves
        saves.onDeleteAsk = { [weak self] photo, answer in self?.askDelete(photo, answer) ?? answer("cancel") }
        saves.onDeleted = { [weak self] photo in self?.showNext(after: photo) }
        saves.onDuplicate = { [weak self] photo, copy in
            self?.browser.duplicated(photo, as: copy)
            self?.load(copy, browse: false)
        }
        saves.onRename = { [weak self] old, new in
            self?.browser.renamed(old, to: new)
            handler.renamed(old, to: new)
        }
        webView.configuration.userContentController.addScriptMessageHandler(saves, contentWorld: .page, name: "rawRushSaves")
        // What the page can ask of the app (src/raw/native-decode.ts), and how
        // far above SDR white the window's screen can show (src/state/hdr-store.ts).
        let headroom = (window.screen ?? NSScreen.main)?.maximumPotentialExtendedDynamicRangeColorComponentValue ?? 1
        webView.configuration.userContentController.addUserScript(WKUserScript(
            source: "window.__rawRushApp = {decode: true, hdrExport: \(PhotoCodec.canEncodeHDR), share: true, video: true, rename: true, startInViewer: \(startInViewer)}; window.__rawRushScreenInfo = {headroom: \(headroom)};"
                + (CommandLine.arguments.contains("--snapshot") ? " window.__rawRushTest = true;" : ""),
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        NotificationCenter.default.addObserver(forName: NSWindow.didChangeScreenNotification, object: window, queue: .main) { [weak self] _ in
            self?.reportScreen()
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            self?.reportScreen()
        }
        // Keys reach the page without clicking into it first.
        window.initialFirstResponder = webView
        webView.load(URLRequest(url: URL(string: "\(appScheme)://\(appHost)\(basePath)index.html")!))
    }

    required init?(coder: NSCoder) { fatalError() }

    // First launch: 85% of the screen's usable area (menu bar and Dock
    // excluded), centred — so it suits both a laptop and a big external
    // display. Later launches restore the last frame, clamped back on screen
    // in case the display it was on is gone or smaller.
    private func placeWindow(_ window: NSWindow) {
        let autosaveName = "RAWEditorWindow"
        window.setFrameAutosaveName(autosaveName)
        let restored = window.setFrameUsingName(autosaveName)
        guard let visible = (window.screen ?? NSScreen.main ?? NSScreen.screens.first)?.visibleFrame else { return }
        var frame = window.frame
        if !restored {
            frame.size = NSSize(width: (visible.width * 0.85).rounded(), height: (visible.height * 0.85).rounded())
            frame.origin = NSPoint(x: visible.midX - frame.width / 2, y: visible.midY - frame.height / 2)
        }
        frame.size.width = min(max(frame.width, window.minSize.width), visible.width)
        frame.size.height = min(max(frame.height, window.minSize.height), visible.height)
        frame.origin.x = min(max(frame.minX, visible.minX), visible.maxX - frame.width)
        frame.origin.y = min(max(frame.minY, visible.minY), visible.maxY - frame.height)
        window.setFrame(frame, display: false)
    }

    func zoomImage(_ action: String) {
        webView.evaluateJavaScript("window.__rawEditorZoom && window.__rawEditorZoom('\(action)')", completionHandler: nil)
    }

    // Open a file from Finder / File ▸ Open… / Recent; the arrow keys then
    // step through its folder. `viewer`: show it in the photo viewer (opened
    // from Finder or the Dock); otherwise the page keeps its mode.
    func open(_ url: URL, viewer: Bool = false, list: [URL] = []) {
        browser.setCurrent(url, list: list)
        saves?.removed.restore(url)
        load(url, browse: false, viewer: viewer)
    }

    // Arrow keys: the previous/next photo in the current photo's folder (or the
    // previous/next liked one there), or in the name-sorted list it's from.
    private var likedOnly = false
    func browse(_ step: Int) {
        browser.step(step, where: shown) { [weak self] outcome in
            guard let self else { return }
            switch outcome {
            case .file(let url): self.load(url, browse: true)
            case .end: break // past either end: nothing happens, as in Photos or Lightroom
            case .unreadable(let folder, let error): self.reportUnreadable(folder, error)
            }
        }
    }

    /// Which of a folder's photos the arrow keys show: not those removed from
    /// RawRush and, with "Liked only", just the liked ones.
    private var shown: (URL) -> Bool {
        let removed = saves?.removed, likes = likedOnly ? saves?.likes : nil
        return { url in
            if removed?.contains(url) == true { return false }
            guard let likes else { return true }
            return LikedPhotos.name(of: url).map(likes.contains) ?? false
        }
    }

    // D or the trash button: only take the photo out of RawRush, or move its
    // file to the Trash too? Return picks the one that keeps the file.
    private func askDelete(_ photo: URL, _ answer: @escaping (String) -> Void) {
        let args = CommandLine.arguments // test hook: `--delete-answer <remove|trash|cancel>`
        if let i = args.firstIndex(of: "--delete-answer"), i + 1 < args.count { answer(args[i + 1]); return }
        guard let window, window.attachedSheet == nil else { answer("cancel"); return }
        let alert = NSAlert()
        alert.messageText = "Delete “\(photo.lastPathComponent)”?"
        alert.informativeText = "Remove from RawRush: the photo stays in Finder, but RawRush no longer shows it. Open it from Finder to bring it back.\n\nMove to Trash: the photo leaves its folder in Finder too. You can put it back until you empty the Trash.\n\nEither way, its RawRush edits go to the Trash."
        alert.addButton(withTitle: "Remove from RawRush")
        let trash = alert.addButton(withTitle: "Move to Trash")
        trash.hasDestructiveAction = true
        trash.keyEquivalent = "\u{8}"
        trash.keyEquivalentModifierMask = .command
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { response in
            answer(response == .alertFirstButtonReturn ? "remove" : response == .alertSecondButtonReturn ? "trash" : "cancel")
        }
    }

    /// The next photo in the folder, else the one before, else none.
    private func showNext(after photo: URL) {
        browser.leave(photo, where: shown) { [weak self] outcome in
            guard let self else { return }
            switch outcome {
            case .file(let url): self.load(url, browse: true)
            case .end: self.webView.evaluateJavaScript("window.__rawEditorClosePhoto && window.__rawEditorClosePhoto()", completionHandler: nil)
            case .unreadable(let folder, let error):
                self.webView.evaluateJavaScript("window.__rawEditorClosePhoto && window.__rawEditorClosePhoto()", completionHandler: nil)
                self.reportUnreadable(folder, error)
            }
        }
    }

    // Serve the file through the scheme handler and let the page fetch it
    // into a File, then run the normal open pipeline.
    private func load(_ url: URL, browse: Bool, viewer: Bool = false) {
        saves?.notePhoto(url)
        guard pageLoaded else { pendingLoads.append((url, browse, viewer)); return }
        let token = schemeHandler.registerExternal(url)
        let args = String(data: try! JSONSerialization.data(withJSONObject: ["/__external/\(token)", url.lastPathComponent]), encoding: .utf8)!
        let js = """
        (async () => {
          const [src, name] = \(args);
          for (let i = 0; i < 100 && !window.__rawEditorOpenURL; i++) await new Promise(r => setTimeout(r, 50));
          await window.__rawEditorOpenURL(src, name, \(browse), \(viewer));
        })()
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Tells the page how far above SDR white the window's screen can show:
    /// 1 means SDR only (e.g. an external display with High Dynamic Range off
    /// in System Settings › Displays). Sent when the window changes screens or
    /// display settings change; the page's HDR badge and auto mode follow it.
    private var reportedHeadroom: CGFloat = -1
    func reportScreen(force: Bool = false) {
        guard pageLoaded, let screen = window?.screen else { return }
        let headroom = screen.maximumPotentialExtendedDynamicRangeColorComponentValue
        guard force || headroom != reportedHeadroom else { return }
        reportedHeadroom = headroom
        webView.evaluateJavaScript("window.__rawRushScreenInfo = {headroom: \(headroom)}; window.dispatchEvent(new Event('rawrush-screen'))", completionHandler: nil)
    }

    // The page's Share button: the macOS share menu (AirDrop, Messages, Mail,
    // Notes, Photos…) for photos with their edits, under the button.
    private var sharePicker: NSSharingServicePicker?
    /// Test runs (`--snapshot`) don't show the menu (it could take the
    /// user's clicks); they report what it would show in the status JSON.
    private(set) var shareReportForTesting = ""

    func share(_ files: [URL], from rect: CGRect) {
        // CSS pixels are the web view's points (the page isn't zoomed).
        var anchor = NSRect(x: rect.minX, y: rect.minY, width: max(rect.width, 1), height: max(rect.height, 1))
        if !webView.isFlipped { anchor.origin.y = webView.bounds.height - anchor.maxY }
        let below: NSRectEdge = webView.isFlipped ? .maxY : .minY
        if CommandLine.arguments.contains("--snapshot") {
            let list = files.map { "\($0.path) \((try? $0.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) bytes" }
            shareReportForTesting = "\(list.joined(separator: "; ")) at [\(Int(anchor.minX)),\(Int(anchor.minY)),\(Int(anchor.width)),\(Int(anchor.height))] in \(Int(webView.bounds.width))x\(Int(webView.bounds.height)) flipped:\(webView.isFlipped)"
            return
        }
        let picker = NSSharingServicePicker(items: files)
        sharePicker = picker
        picker.show(relativeTo: anchor, of: webView, preferredEdge: below)
    }

    private var saves: EditSaves?

    /// A photo picked in the page's file panel: the arrow keys browse its
    /// folder, and its save file records where it is (for Recent).
    private func picked(_ url: URL) {
        browser.setCurrent(url)
        saves?.removed.restore(url)
        saves?.notePhoto(url)
    }

    // Recent: open the photo where its save file says it is, as if from
    // Finder. If it isn't there any more, ask where it is now.
    private func reopen(_ url: URL, found: Bool, list: [URL]) {
        if found { open(url, list: list); return }
        if Self.answerPanelForTesting({ [weak self] picked in if let picked { self?.open(picked) } }) { return }
        guard let window else { return }
        let folder = url.deletingLastPathComponent()
        let panel = NSOpenPanel()
        panel.message = "“\(url.lastPathComponent)” is no longer in “\(folder.lastPathComponent)”. Find it to open it again."
        panel.canChooseDirectories = false
        panel.directoryURL = FileManager.default.fileExists(atPath: folder.path) ? folder : nil
        panel.beginSheetModal(for: window) { [weak self] result in
            if result == .OK, let picked = panel.url { self?.open(picked) }
        }
    }

    /// Test hook: `--pick <file>` (or `--pick CANCEL`) answers a file panel
    /// after `--pick-delay` seconds (default 0.5) instead of showing it.
    private static func answerPanelForTesting(_ done: @escaping (URL?) -> Void) -> Bool {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--pick"), i + 1 < args.count else { return false }
        let delay = args.firstIndex(of: "--pick-delay").flatMap { $0 + 1 < args.count ? Double(args[$0 + 1]) : nil } ?? 0.5
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            done(args[i + 1] == "CANCEL" ? nil : URL(fileURLWithPath: args[i + 1]))
        }
        return true
    }

    private func reportUnreadable(_ folder: URL, _ error: Error) {
        // Once per folder: holding an arrow key shouldn't stack alerts.
        guard reportedFolders.insert(folder.path).inserted, let window else { return }
        let alert = NSAlert()
        alert.messageText = "Can’t browse “\(folder.lastPathComponent)”"
        alert.informativeText = "\(error.localizedDescription)\n\nTo step through its photos with the arrow keys, allow RawRush in System Settings › Privacy & Security › Files & Folders."
        alert.beginSheetModal(for: window)
    }

    private func reportSaveError(_ error: Error) {
        // Once per launch: every edit tries to save.
        guard !reportedSaveError, let window else { return }
        reportedSaveError = true
        let alert = NSAlert()
        alert.messageText = "Can’t save your edits"
        alert.informativeText = "RawRush keeps each photo’s edits in Documents › RawRush saves, but couldn’t write there: \(error.localizedDescription)\n\nAllow RawRush in System Settings › Privacy & Security › Files & Folders."
        alert.beginSheetModal(for: window)
    }

    // Test hook (`--press`): an arrow key through the window's responder
    // chain, as if typed.
    func pressArrowForTesting(_ key: String) {
        let keys: [String: (code: UInt16, char: Int)] = [
            "left": (123, NSLeftArrowFunctionKey), "right": (124, NSRightArrowFunctionKey),
            "down": (125, NSDownArrowFunctionKey), "up": (126, NSUpArrowFunctionKey),
        ]
        guard let key = keys[key], let scalar = UnicodeScalar(key.char), let window else { return }
        let chars = String(Character(scalar))
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            if let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [.function, .numericPad],
                                            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                                            context: nil, characters: chars, charactersIgnoringModifiers: chars,
                                            isARepeat: false, keyCode: key.code) {
                if type == .keyDown, alertArrowKey?(event) == true { continue }
                window.sendEvent(event)
            }
        }
    }

    // MARK: WKNavigationDelegate
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageLoaded = true
        self.webView.pageLoaded()
        reportScreen(force: true)
        let queued = pendingLoads
        pendingLoads.removeAll()
        queued.forEach { load($0.url, browse: $0.browse, viewer: $0.viewer) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download); return }
        if let url = action.request.url, let scheme = url.scheme, ["http", "https", "mailto"].contains(scheme),
           action.navigationType == .linkActivated {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    // MARK: WKDownloadDelegate — ask where to save exports
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        let folder = FileManager.default.urls(for: .picturesDirectory, in: .userDomainMask).first
        panel.nameFieldStringValue = Self.freeVersion(of: suggestedFilename, in: folder)
        panel.directoryURL = folder
        panel.canCreateDirectories = true
        guard let window else { completionHandler(nil); return }
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { completionHandler(nil); return }
            try? FileManager.default.removeItem(at: url)  // user already confirmed overwrite
            completionHandler(url)
        }
    }

    /// Exports are named `<photo>_v1.<ext>` by the page: this picks the first
    /// `_vN` not already in `folder` (`_v2` if `_v1` exists, and so on).
    static func freeVersion(of name: String, in folder: URL?) -> String {
        let ext = (name as NSString).pathExtension
        let stem = (name as NSString).deletingPathExtension
        guard let folder, let mark = stem.range(of: "_v", options: .backwards),
              let first = Int(stem[mark.upperBound...]), first > 0 else { return name }
        let base = stem[..<mark.lowerBound]
        func named(_ n: Int) -> String { ext.isEmpty ? "\(base)_v\(n)" : "\(base)_v\(n).\(ext)" }
        var n = first
        while FileManager.default.fileExists(atPath: folder.appendingPathComponent(named(n)).path) { n += 1 }
        return named(n)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        NSLog("Download failed: \(error.localizedDescription)")
    }

    // MARK: WKUIDelegate — file picker and JS dialogs
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        // Test hook: `--pick <file>` (or `--pick CANCEL`) answers the page's
        // file picker after `--pick-delay` seconds (default 0.5) instead of
        // showing the panel, so the web Open button path can be tested.
        if Self.answerPanelForTesting({ [weak self] url in
            if let url { self?.picked(url) }
            completionHandler(url.map { [$0] })
        }) { return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        guard let window else { completionHandler(nil); return }
        panel.beginSheetModal(for: window) { [weak self] result in
            // The picked photo is where the arrow keys browse from.
            if result == .OK, let first = panel.urls.first { self?.picked(first) }
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "RawRush"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        guard let window else { alert.runModal(); completionHandler(); return }
        // An arrow key closes the message and keeps browsing in its direction,
        // so a photo that won't open doesn't stop a run through the folder.
        var monitor: Any?
        alert.beginSheetModal(for: window) { [weak self] _ in
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
            self?.alertArrowKey = nil
            completionHandler()
        }
        let arrowKey: (NSEvent) -> Bool = { [weak self, weak window, weak alert] event in
            guard let self, let window, let alert, window.attachedSheet === alert.window,
                  let step = Self.browseStep(event) else { return false }
            window.endSheet(alert.window)
            self.browse(step)
            return true
        }
        alertArrowKey = arrowKey
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { arrowKey($0) ? nil : $0 }
    }

    /// −1 for ← and ↑, +1 for → and ↓, as the page's arrow keys browse; nil
    /// for other keys or with ⌘, ⌃ or ⌥ held.
    private static func browseStep(_ event: NSEvent) -> Int? {
        guard event.modifierFlags.intersection([.command, .control, .option]).isEmpty else { return nil }
        switch event.keyCode {
        case 123, 126: return -1
        case 124, 125: return 1
        default: return nil
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = "RawRush"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        guard let window else { completionHandler(alert.runModal() == .alertFirstButtonReturn); return }
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // Big images can exhaust the web process; reload instead of showing a blank window.
        pageLoaded = false
        webView.reload()
    }
}

// MARK: - App delegate

final class AppDelegate: NSObject, NSApplicationDelegate {
    var controller: EditorWindowController?
    private var launchOpens: [URL] = []

    func applicationWillFinishLaunching(_ notification: Notification) {
        buildMenu()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let dist = Bundle.main.resourceURL?.appendingPathComponent("web") else { fatalError("missing web resources") }
        ShareFiles.clear()
        // Launched to open photos from Finder: the page starts in the photo
        // viewer, so the editor never flashes up first.
        let args = CommandLine.arguments
        controller = EditorWindowController(distRoot: dist, startInViewer: !launchOpens.isEmpty || args.contains("--open"))
        controller?.showWindow(nil)
        launchOpens.forEach { controller?.open($0, viewer: true) }
        launchOpens.removeAll()
        // Test hook: `RawRush --open <file>` opens it as Finder would.
        if let i = args.firstIndex(of: "--open"), i + 1 < args.count {
            controller?.open(URL(fileURLWithPath: args[i + 1]), viewer: true)
        }
        // Test hook: `--press right@4,left@6.5` types arrow keys at those
        // times (seconds after launch).
        if let p = args.firstIndex(of: "--press"), p + 1 < args.count, let controller {
            for item in args[p + 1].split(separator: ",") {
                let parts = item.split(separator: "@")
                guard parts.count == 2, let at = Double(parts[1]) else { continue }
                DispatchQueue.main.asyncAfter(deadline: .now() + at) { controller.pressArrowForTesting(String(parts[0])) }
            }
        }
        // Test hook: `--snapshot <out.png>` writes a window snapshot plus a
        // JSON status file (<out>.json) after 25 s (`--snapshot-delay <s>`), then quits.
        if let i = args.firstIndex(of: "--snapshot"), i + 1 < args.count, let controller {
            let out = URL(fileURLWithPath: args[i + 1])
            func seconds(_ flag: String, _ fallback: Double) -> Double {
                args.firstIndex(of: flag).flatMap { $0 + 1 < args.count ? Double(args[$0 + 1]) : nil } ?? fallback
            }
            // Optional `--eval <js>`: run in the page after 20 s (`--eval-delay <s>`)
            if let e = args.firstIndex(of: "--eval"), e + 1 < args.count {
                DispatchQueue.main.asyncAfter(deadline: .now() + seconds("--eval-delay", 20)) {
                    controller.webView.evaluateJavaScript(args[e + 1], completionHandler: nil)
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds("--snapshot-delay", 25)) {
                let js = """
                JSON.stringify({
                  openButton: (() => { const b = document.querySelector('.toolbar-btn--primary')?.getBoundingClientRect(); return b ? [b.left, b.top, b.width, b.height] : null })(),
                  viewport: [innerWidth, innerHeight],
                  zoomTransform: document.querySelector('.canvas-container canvas')?.style.transform ?? null,
                  evalResult: window.__evalResult ?? null,
                  fileName: document.querySelector('.toolbar-filename')?.textContent ?? null,
                  loading: !!document.querySelector('.loading-overlay'),
                  canvas: (() => { const c = document.querySelector('.canvas-container canvas'); return c ? [c.width, c.height] : null })(),
                  empty: !!document.querySelector('.canvas-empty-state'),
                })
                """
                controller.webView.evaluateJavaScript(js) { result, error in
                    var status = (result as? String) ?? "error: \(String(describing: error))"
                    if let window = controller.window {
                        // Window geometry (points, window coords, origin bottom-left)
                        func r(_ v: NSRect?) -> String { v.map { "[\(Int($0.minX)),\(Int($0.minY)),\(Int($0.width)),\(Int($0.height))]" } ?? "null" }
                        let close = window.standardWindowButton(.closeButton)
                        let zoom = window.standardWindowButton(.zoomButton)
                        let closeRect = close.flatMap { $0.superview?.convert($0.frame, to: nil) }
                        let zoomRect = zoom.flatMap { $0.superview?.convert($0.frame, to: nil) }
                        let webRect = controller.webView.convert(controller.webView.bounds, to: nil)
                        status += "\n{\"window\":\(r(window.frame)),\"screenVisible\":\(r(window.screen?.visibleFrame)),\"web\":\(r(webRect)),\"close\":\(r(closeRect)),\"zoomBtn\":\(r(zoomRect)),\"movable\":\(window.isMovable),\"keysToWeb\":\(window.firstResponder === controller.webView),\"sheet\":\(window.attachedSheet != nil),\"edr\":\"\(edrReport(window))\",\"share\":\"\(controller.shareReportForTesting)\"}"
                        // Title bar strip as an image (the web content is drawn out of process, so it shows blank here)
                        if let frameView = window.contentView?.superview,
                           let rep = frameView.bitmapImageRepForCachingDisplay(in: frameView.bounds) {
                            frameView.cacheDisplay(in: frameView.bounds, to: rep)
                            try? rep.representation(using: .png, properties: [:])?.write(to: out.deletingPathExtension().appendingPathExtension("frame.png"))
                        }
                    }
                    try? status.write(to: out.appendingPathExtension("json"), atomically: true, encoding: .utf8)
                    // A hidden window never draws, so its snapshot never comes: quit anyway.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { NSApp.terminate(nil) }
                    controller.webView.takeSnapshot(with: nil) { image, _ in
                        if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                           let png = rep.representation(using: .png, properties: [:]) {
                            try? png.write(to: out)
                        }
                        NSApp.terminate(nil)
                    }
                }
            }
        }
        // A test run (`--snapshot`) stays in the background so it can't take
        // the keyboard from whatever app is in use (`--press` types into the
        // window directly).
        if !args.contains("--snapshot") { NSApp.activate() }
        // Test hook (`--float`): keep the window above other apps' windows without
        // taking keyboard focus, so a screenshot run renders (covered windows don't).
        if args.contains("--float"), let window = controller?.window {
            window.level = .floating
            window.orderFrontRegardless()
        }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        // From Finder or the Dock: the photo viewer.
        if let controller { urls.forEach { controller.open($0, viewer: true) } } else { launchOpens.append(contentsOf: urls) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    @objc func openDocument(_ sender: Any?) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = PhotoFormats.extensions.compactMap { UTType(filenameExtension: $0) }
        if panel.runModal() == .OK, let url = panel.url { controller?.open(url) }
    }

    @objc func reloadPage(_ sender: Any?) { controller?.webView.reload() }
    @objc func zoomInImage(_ sender: Any?) { controller?.zoomImage("in") }
    @objc func zoomOutImage(_ sender: Any?) { controller?.zoomImage("out") }
    @objc func zoomToFit(_ sender: Any?) { controller?.zoomImage("fit") }

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About RawRush", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide RawRush", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Quit RawRush", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let fileItem = NSMenuItem()
        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(withTitle: "Open…", action: #selector(openDocument(_:)), keyEquivalent: "o")
        fileMenu.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileItem.submenu = fileMenu
        main.addItem(fileItem)

        // Edit menu so copy/paste work in text fields (undo/redo stay with the app's own Z/X keys)
        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(withTitle: "Zoom In", action: #selector(zoomInImage(_:)), keyEquivalent: "+")
        // ⌘= (no Shift) should zoom in too, like every other Mac app
        let zoomInAlt = viewMenu.addItem(withTitle: "Zoom In", action: #selector(zoomInImage(_:)), keyEquivalent: "=")
        zoomInAlt.isHidden = true
        zoomInAlt.allowsKeyEquivalentWhenHidden = true
        viewMenu.addItem(withTitle: "Zoom Out", action: #selector(zoomOutImage(_:)), keyEquivalent: "-")
        viewMenu.addItem(withTitle: "Fit in Window", action: #selector(zoomToFit(_:)), keyEquivalent: "0")
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "Reload", action: #selector(reloadPage(_:)), keyEquivalent: "r")
        viewMenu.items.last?.keyEquivalentModifierMask = [.command, .shift]
        viewMenu.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        viewMenu.items.last?.keyEquivalentModifierMask = [.command, .control]
        viewItem.submenu = viewMenu
        main.addItem(viewItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowItem.submenu = windowMenu
        main.addItem(windowItem)
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = main
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
