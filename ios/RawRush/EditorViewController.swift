import UIKit
import WebKit

/// The editor: the web app full screen, with what a browser tab can't do on
/// iPhone (the original photo from Photos, HDR decoding, the share sheet,
/// saving exports) done natively.
final class EditorViewController: UIViewController, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    private var webView: WKWebView!
    private var schemeHandler: BundleSchemeHandler!
    private var picker: PhotoPicker?
    private var saves: EditSaves?
    private var pageLoaded = false
    private var pendingOpens: [URL] = []
    /// Where each export is being written, by download.
    private var downloadFiles: [ObjectIdentifier: URL] = [:]

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func loadView() {
        let root = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)
        schemeHandler = BundleSchemeHandler(root: root)
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(schemeHandler, forURLScheme: appScheme)
        config.websiteDataStore = .default()
        let content = config.userContentController
        content.add(ScriptMessageRelay { [weak self] _ in self?.showPicker() }, name: "rawRushPick")
        // Saved edits (Documents › RawRush saves); Recent opens the photo's copy.
        let saves = EditSaves(onOpen: { [weak self] url in
            guard let self else { return }
            if let url { self.open(url); return }
            self.showMessage("RawRush no longer has its copy of this photo. Pick it again in Photos or Files and its edits come back.") { [weak self] in
                self?.showPicker()
            }
        })
        self.saves = saves
        content.addScriptMessageHandler(saves, contentWorld: .page, name: "rawRushSaves")
        // What the page can ask of the app (src/raw/native-decode.ts,
        // src/utils/native-pick.ts) and how far above SDR white the screen
        // goes (src/state/hdr-store.ts).
        content.addUserScript(WKUserScript(
            source: "window.__rawRushApp = {decode: true, hdrExport: \(PhotoCodec.canEncodeHDR), share: true, video: true, pick: true, platform: 'ios'};"
                + " window.__rawRushScreenInfo = {headroom: \(Self.headroom(of: nil))};",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))

        webView = WKWebView(frame: .zero, configuration: config)
        webView.isInspectable = true
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = Self.background
        webView.scrollView.backgroundColor = Self.background
        // The page lays itself out; the web view mustn't scroll or bounce.
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false

        let container = UIView()
        container.backgroundColor = Self.background
        container.addSubview(webView)
        webView.translatesAutoresizingMaskIntoConstraints = false
        // Inside the safe area: clear of the Dynamic Island and home indicator.
        let safe = container.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: safe.topAnchor),
            webView.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        view = container

        schemeHandler.onShare = { [weak self] file, rect in self?.share([file], from: rect) }
        webView.load(URLRequest(url: URL(string: "\(appScheme)://\(appHost)\(basePath)index.html")!))
    }

    /// The toolbar's color (--bg-secondary), behind the status bar.
    static let background = UIColor(red: 0x1E / 255, green: 0x1E / 255, blue: 0x21 / 255, alpha: 1)

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        reportScreen()
    }

    /// How far above SDR white the screen can show (1 = SDR only).
    private static func headroom(of screen: UIScreen?) -> CGFloat {
        let screen = screen ?? UIScreen.main
        return max(1, screen.potentialEDRHeadroom)
    }

    private func reportScreen() {
        guard pageLoaded else { return }
        let headroom = Self.headroom(of: view.window?.windowScene?.screen)
        webView.evaluateJavaScript("window.__rawRushScreenInfo = {headroom: \(headroom)}; window.dispatchEvent(new Event('rawrush-screen'))")
    }

    // MARK: Opening photos

    private func showPicker() {
        let picker = PhotoPicker(onPick: { [weak self] url in self?.open(url) },
                                 onError: { [weak self] message in self?.showMessage(message) })
        self.picker = picker
        let anchor = CGRect(x: view.safeAreaInsets.left + 40, y: view.safeAreaInsets.top + 24, width: 1, height: 1)
        picker.present(from: self, anchor: anchor)
    }

    /// Opens a local photo file in the editor (served to the page by token).
    func open(_ url: URL) {
        saves?.notePhoto(url)
        guard pageLoaded else { pendingOpens.append(url); return }
        let token = schemeHandler.registerExternal(url)
        let args = String(data: try! JSONSerialization.data(withJSONObject: ["/__external/\(token)", url.lastPathComponent]), encoding: .utf8)!
        webView.evaluateJavaScript("""
        (async () => {
          const [src, name] = \(args);
          for (let i = 0; i < 100 && !window.__rawEditorOpenURL; i++) await new Promise(r => setTimeout(r, 50));
          await window.__rawEditorOpenURL(src, name, false);
        })()
        """)
    }

    // MARK: Sharing and saving

    /// The share sheet (AirDrop, Messages, Save Image to Photos, Save to Files…)
    /// for files, from a rect in the page (CSS pixels = the web view's points).
    private func share(_ files: [URL], from rect: CGRect) {
        let sheet = UIActivityViewController(activityItems: files, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = rect.isEmpty ? CGRect(x: webView.bounds.midX, y: 40, width: 1, height: 1) : rect
        present(sheet, animated: true)
    }

    private func showMessage(_ message: String, done: (() -> Void)? = nil) {
        let alert = UIAlertController(title: "RawRush", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done?() })
        (presentedViewController ?? self).present(alert, animated: true)
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageLoaded = true
        reportScreen()
        let queued = pendingOpens
        pendingOpens.removeAll()
        queued.forEach(open)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download); return }
        if let url = action.request.url, let scheme = url.scheme, ["http", "https", "mailto"].contains(scheme),
           action.navigationType == .linkActivated {
            UIApplication.shared.open(url)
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

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // A big photo can exhaust the web process: reload rather than show a blank page.
        pageLoaded = false
        webView.reload()
    }

    // MARK: WKDownloadDelegate — exports go to the share sheet (Save Image, Save to Files…)

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("Exports", isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = suggestedFilename.isEmpty ? "Photo.jpg" : suggestedFilename.replacingOccurrences(of: "/", with: "_")
        let file = dir.appendingPathComponent(name)
        downloadFiles[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloadFiles.removeValue(forKey: ObjectIdentifier(download)) else { return }
        share([file], from: .zero)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadFiles.removeValue(forKey: ObjectIdentifier(download))
        showMessage("The export couldn’t be saved: \(error.localizedDescription)")
    }

    // MARK: WKUIDelegate — JS dialogs

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        showMessage(message, done: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: "RawRush", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        (presentedViewController ?? self).present(alert, animated: true)
    }
}
