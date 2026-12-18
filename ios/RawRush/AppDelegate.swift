// RawRush for iPhone and iPad: the same editor as the Mac app (the built web
// app in a WKWebView, served by WebAppServer in apple/Shared), with photos
// decoded by iOS (PhotoCodec, also shared) so ProRAW and HDR photos open as
// they are.

import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Leftovers from the last run: shared photos, and photo copies past
        // the newest few (Recent opens those).
        ShareFiles.clear()
        PhotoImports.prune()
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Editor", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var editor: EditorViewController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let editor = EditorViewController()
        self.editor = editor
        let window = UIWindow(windowScene: scene)
        window.rootViewController = editor
        window.overrideUserInterfaceStyle = .dark
        window.makeKeyAndVisible()
        self.window = window
        // Launched by "Open in RawRush" (Files, the share sheet, AirDrop).
        open(connectionOptions.urlContexts)
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        open(contexts)
    }

    private func open(_ contexts: Set<UIOpenURLContext>) {
        guard let url = contexts.first?.url, url.isFileURL else { return }
        if let copy = PhotoImports.copy(url) { editor?.open(copy) }
    }
}

/// Photos picked or handed over by other apps are copied into the app's own
/// folder (one subfolder each): the originals may vanish when the picker or
/// the other app is done, the editor decodes a photo again when HDR is
/// switched on or off, and Recent opens the copy again with its edits. The
/// newest `keep` copies stay; older ones are removed at launch.
enum PhotoImports {
    static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Photos", isDirectory: true)
    static let keep = 40

    /// Removes all but the newest `keep` copies (and the old temporary folder).
    static func prune() {
        let fm = FileManager.default
        try? fm.removeItem(at: fm.temporaryDirectory.appendingPathComponent("Imports", isDirectory: true))
        let key = URLResourceKey.creationDateKey
        guard let dirs = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [key], options: [.skipsHiddenFiles])
        else { return }
        let dated = dirs.map { ($0, (try? $0.resourceValues(forKeys: [key]).creationDate) ?? .distantPast) }
        for (dir, _) in dated.sorted(by: { $0.1 > $1.1 }).dropFirst(keep) { try? fm.removeItem(at: dir) }
    }

    /// `<uuid>/<name>` for a copy in the folder (what a save records).
    static func relativePath(of url: URL) -> String? {
        let base = folder.standardizedFileURL.path + "/"
        let path = url.standardizedFileURL.path
        return path.hasPrefix(base) ? String(path.dropFirst(base.count)) : nil
    }

    /// The copy a save recorded, if it's still there.
    static func resolve(_ relative: String) -> URL? {
        guard !relative.isEmpty, !relative.hasPrefix("/"), !relative.contains("..") else { return nil }
        let url = folder.appendingPathComponent(relative)
        return FileManager.default.isReadableFile(atPath: url.path) ? url : nil
    }

    /// A copy of `url` (security-scoped or not) named `name`, or nil.
    static func copy(_ url: URL, named name: String? = nil) -> URL? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let dir = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        var fileName = (name ?? url.lastPathComponent).replacingOccurrences(of: "/", with: "_")
        if fileName.isEmpty || fileName.hasPrefix(".") { fileName = "Photo" + fileName }
        let target = dir.appendingPathComponent(fileName)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: url, to: target)
            return target
        } catch {
            NSLog("RawRush: couldn’t copy \(url.lastPathComponent): \(error.localizedDescription)")
            return nil
        }
    }
}
