// RawRush for iPhone and iPad: the same editor as the Mac app (the built web
// app in a WKWebView, served by WebAppServer in apple/Shared), with photos
// decoded by iOS (PhotoCodec, also shared) so ProRAW and HDR photos open as
// they are.

import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Leftovers from the last run: shared and exported photos, and copies
        // of photos that aren't in Recent any more.
        ShareFiles.clear()
        try? FileManager.default.removeItem(at: EditorViewController.exportsFolder)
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
    private static let photoActivity = "io.github.pratikjaiswal1998.rawrush.photo" // also in Info.plist
    private static let inUse = "inUse" // in UserDefaults: whether the app was on screen when it ended

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let editor = EditorViewController()
        self.editor = editor
        let window = UIWindow(windowScene: scene)
        window.rootViewController = editor
        window.overrideUserInterfaceStyle = .dark
        window.makeKeyAndVisible()
        self.window = window
        // iOS had closed the app while it was off screen, to free memory: back
        // to the photo that was open. Not if the app ended while in use: that
        // photo may be the reason.
        let photo = session.stateRestorationActivity?.userInfo?["photo"] as? String
        if !UserDefaults.standard.bool(forKey: Self.inUse), let photo = photo.flatMap(PhotoImports.resolve) { editor.open(photo) }
        // Launched by "Open in RawRush" (Files, the share sheet, AirDrop).
        open(connectionOptions.urlContexts)
    }

    func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
        guard let photo = editor?.photo.flatMap(PhotoImports.relativePath) else { return nil }
        let activity = NSUserActivity(activityType: Self.photoActivity)
        activity.addUserInfoEntries(from: ["photo": photo])
        return activity
    }

    func sceneDidBecomeActive(_ scene: UIScene) { UserDefaults.standard.set(true, forKey: Self.inUse) }
    func sceneDidEnterBackground(_ scene: UIScene) { UserDefaults.standard.set(false, forKey: Self.inUse) }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        open(contexts)
    }

    private func open(_ contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url, url.isFileURL, let copy = PhotoImports.receive(url) { editor?.open(copy) }
    }
}

/// Photos picked or handed over by other apps are copied into the app's own
/// folder (one subfolder each): the originals may vanish when the picker or
/// the other app is done, the editor decodes a photo again when HDR is
/// switched on or off, and Recent opens the copy again with its edits.
enum PhotoImports {
    static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Photos", isDirectory: true)

    /// Subfolders of photos other apps handed over start with this.
    private static let received = "received-"

    /// At launch: keeps the copies of the 20 photos opened or edited last.
    /// Recent shows 10; the rest move up when some are removed from it. A photo
    /// another app handed over stays as long as its edits do: after AirDrop,
    /// say, there may be no other copy on the iPhone. So does a liked photo,
    /// until it's unliked: Share sends all of those at once.
    static func prune() {
        let fm = FileManager.default
        let opened = EditSaves.savedCopies().compactMap { $0.split(separator: "/").first.map(String.init) }
        let liked = EditSaves.likedCopies().compactMap { $0.split(separator: "/").first.map(String.init) }
        let kept = Set(opened.prefix(20) + opened.filter { $0.hasPrefix(received) } + liked)
        guard let dirs = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
        else { return }
        for dir in dirs where !kept.contains(dir.lastPathComponent) { try? fm.removeItem(at: dir) }
    }

    /// `<subfolder>/<name>` for a copy in the folder (what a save records).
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

    /// A copy of a photo another app handed over. iOS had put it in Documents ›
    /// Inbox, where it isn't needed any more.
    static func receive(_ url: URL) -> URL? {
        guard let copy = copy(url, in: received + UUID().uuidString) else { return nil }
        if url.deletingLastPathComponent().lastPathComponent == "Inbox" { try? FileManager.default.removeItem(at: url) }
        return copy
    }

    /// A copy of `url` (security-scoped or not) named `name`, or nil.
    static func copy(_ url: URL, named name: String? = nil, in subfolder: String = UUID().uuidString) -> URL? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let dir = folder.appendingPathComponent(subfolder, isDirectory: true)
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
