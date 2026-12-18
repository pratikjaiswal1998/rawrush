// RawRush for iPhone and iPad: the same editor as the Mac app (the built web
// app in a WKWebView, served by WebAppServer in apple/Shared), with photos
// decoded by iOS (PhotoCodec, also shared) so ProRAW and HDR photos open as
// they are.

import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Leftovers from the last run: shared photos and picked copies.
        ShareFiles.clear()
        PhotoImports.clear()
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

/// Photos picked or handed over by other apps are copied into a temporary
/// folder (one subfolder each): the originals may vanish when the picker or
/// the other app is done, and the editor decodes a photo again when HDR is
/// switched on or off. Emptied at launch.
enum PhotoImports {
    static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Imports", isDirectory: true)

    static func clear() { try? FileManager.default.removeItem(at: folder) }

    /// A copy of `url` (security-scoped or not) named `name`, or nil.
    static func copy(_ url: URL, named name: String? = nil) -> URL? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let dir = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        var fileName = (name ?? url.lastPathComponent).replacingOccurrences(of: "/", with: "_")
        if fileName.isEmpty || fileName.hasPrefix(".") { fileName = "Photo" + (fileName.isEmpty ? "" : fileName) }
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
