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
        if task.request.httpMethod == "POST", path == "/__decode" || path == "/__encode-hdr" {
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
    /// floats: answers an HDR JPEG (gain map).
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

// MARK: - Photo decoding and HDR encoding (Core Image)

/// The page's own decoders can't read the JPEG XL inside ProRAW from recent
/// iPhones, and never see a photo's HDR: the brighter-than-white highlights a
/// RAW file holds, or the gain map in an iPhone HEIC/JPEG. In the app, Core
/// Image decodes every photo instead and hands the page linear extended-sRGB
/// RGBA half floats, where 1.0 is SDR white and HDR highlights go above it.
enum PhotoCodec {
    struct Failure: LocalizedError, Equatable {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
        /// The app no longer knows the file the page asked it to decode.
        static let gone = Failure("The app no longer has this file open.")
    }

    struct Decoded {
        let pixels: Data          // RGBA half floats, rows top to bottom
        let width: Int
        let height: Int
        let orientation: Int      // EXIF orientation still to apply (RAW); 1 = applied
        let hdrAvailable: Bool    // the photo has an HDR version
        let hdr: Bool             // `pixels` are that HDR version
        let peak: Float           // brightest channel value; above 1 = HDR highlights
    }

    /// One photo at a time: a 48 MP decode needs a few hundred MB while it runs.
    static let queue = DispatchQueue(label: "RawRush.PhotoCodec", qos: .userInitiated)
    /// Largest working size. A 48 MP iPhone ProRAW opens at exactly half its
    /// width and height (12 MP), the size the editor's renderer and Local
    /// Looks are tuned for; smaller photos open at full size.
    static let maxPixels = 4032.0 * 3024.0
    static let linearSRGB = CGColorSpace(name: CGColorSpace.extendedLinearSRGB)!
    static let context = CIContext(options: [
        .workingColorSpace: linearSRGB, .workingFormat: CIFormat.RGBAh, .cacheIntermediates: false,
    ])

    /// `hdr`: the photo's HDR version where it has one, else the SDR one
    /// Photos shows on an SDR screen. HDR comes from: a RAW file's highlights
    /// (CIRAWFilter's extended dynamic range: iPhone ProRAW, JPEG XL
    /// compressed or not, and every camera RAW macOS knows); a gain map (Apple's
    /// or ISO 21496-1, in HEIC, JPEG, AVIF or JPEG XL); a PQ or HLG photo
    /// (HDR AVIF, HEIC, JPEG XL, PNG, TIFF); or values above white in a
    /// floating-point photo (OpenEXR, Radiance .hdr, 16/32-bit float TIFF).
    static func decode(_ data: Data, fileName: String, hdr wantHDR: Bool) throws -> Decoded {
        guard !data.isEmpty else { throw Failure("The photo arrived empty.") }
        let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        // What the bytes are, so a misnamed file still opens; the name is
        // the fallback (and the RAW hint: ImageIO sees some RAWs as TIFF).
        let sniffed = source.flatMap { CGImageSourceGetType($0) }.flatMap { UTType($0 as String) }
        let named = UTType(filenameExtension: (fileName as NSString).pathExtension)
        let rawType = [named, sniffed].compactMap { $0 }.first { $0.conforms(to: .rawImage) }
        if let rawType, let raw = CIRAWFilter(imageData: data, identifierHint: rawType.identifier) {
            // The sensor data itself, never the embedded preview: ProRAW's
            // linear (JPEG XL) image, a Bayer RAW demosaiced by macOS. Pixels
            // as the sensor wrote them, like the page's DNG reader: the page
            // applies the orientation as an editable rotation.
            let orientation = Int(raw.orientation.rawValue)
            raw.orientation = .up
            let size = raw.nativeSize
            raw.scaleFactor = Float(min(1, (maxPixels / max(1, size.width * size.height)).squareRoot()))
            raw.extendedDynamicRangeAmount = wantHDR ? 1 : 0
            guard let image = raw.outputImage else { throw Failure("macOS can’t decode this RAW file.") }
            return try render(image, orientation: orientation, hdrAvailable: true, hdr: wantHDR)
        }
        guard let source, CGImageSourceGetCount(source) > 0 else { throw Failure("macOS can’t read this kind of photo.") }
        let gainMap = hasGainMap(source)
        var options: [CIImageOption: Any] = [.applyOrientationProperty: true]
        if wantHDR && gainMap { options[.expandToHDR] = true }
        guard var image = CIImage(data: data, options: options) else { throw Failure("macOS can’t decode this photo.") }
        let pixels = image.extent.width * image.extent.height
        if pixels > maxPixels {
            let scale = (maxPixels / pixels).squareRoot()
            image = image.applyingFilter("CILanczosScaleTransform", parameters: [kCIInputScaleKey: scale, kCIInputAspectRatioKey: 1])
        }
        // PQ / HLG and floating-point photos decode with their highlights
        // above 1 already. Other photos can't hold HDR, though a wide-gamut
        // one (Display P3, ProPhoto) has saturated colors past 1 in sRGB.
        let decoded = try render(image, orientation: 1, hdrAvailable: gainMap, hdr: wantHDR && gainMap)
        guard !gainMap, decoded.peak > hdrThreshold else { return decoded }
        let hdrTransfer = usesHDRTransfer(source)
        guard hdrTransfer || isFloat(source) else { return decoded }
        guard hdrTransfer || lumaPeak(of: bitmap(decoded)) > hdrThreshold else { return decoded }
        if wantHDR {
            return Decoded(pixels: decoded.pixels, width: decoded.width, height: decoded.height, orientation: 1,
                           hdrAvailable: true, hdr: true, peak: decoded.peak)
        }
        let sdr = toneMappedToSDR(bitmap(decoded), headroom: decoded.peak)
        return try render(sdr, orientation: 1, hdrAvailable: true, hdr: false)
    }

    /// Brighter than this (1 = SDR white) counts as HDR, above rounding.
    static let hdrThreshold: Float = 1.004

    /// Decoded pixels as a Core Image image again (cheap: no new decode).
    private static func bitmap(_ d: Decoded) -> CIImage {
        CIImage(bitmapData: d.pixels, bytesPerRow: d.width * 8, size: CGSize(width: d.width, height: d.height),
                format: .RGBAh, colorSpace: linearSRGB)
    }

    /// An HDR picture brought within SDR white the way macOS shows HDR on an
    /// SDR screen (macOS 14 clips instead).
    private static func toneMappedToSDR(_ image: CIImage, headroom: Float) -> CIImage {
        if #available(macOS 15, *) {
            let toneMap = CIFilter.toneMapHeadroom()
            toneMap.inputImage = image
            toneMap.sourceHeadroom = headroom
            toneMap.targetHeadroom = 1
            if let mapped = toneMap.outputImage { return mapped }
        }
        return image.applyingFilter("CIColorClamp", parameters: [
            "inputMinComponents": CIVector(x: 0, y: 0, z: 0, w: 0), "inputMaxComponents": CIVector(x: 1, y: 1, z: 1, w: 1),
        ])
    }

    private static func render(_ image: CIImage, orientation: Int, hdrAvailable: Bool, hdr: Bool) throws -> Decoded {
        let extent = image.extent.integral
        let width = Int(extent.width), height = Int(extent.height)
        guard width > 0, height > 0, width <= 16384, height <= 16384 else { throw Failure("This photo’s size isn’t supported.") }
        var pixels = Data(count: width * height * 8)
        pixels.withUnsafeMutableBytes { buffer in
            context.render(image, toBitmap: buffer.baseAddress!, rowBytes: width * 8, bounds: extent,
                           format: .RGBAh, colorSpace: linearSRGB)
        }
        // The peak of the pixels just made, not of `image`: measuring that
        // would decode the photo a second time.
        let made = CIImage(bitmapData: pixels, bytesPerRow: width * 8, size: CGSize(width: width, height: height),
                           format: .RGBAh, colorSpace: linearSRGB)
        return Decoded(pixels: pixels, width: width, height: height, orientation: orientation,
                       hdrAvailable: hdrAvailable, hdr: hdr, peak: peak(of: made, in: made.extent))
    }

    /// Brightest R, G or B value in the image (CIAreaMaximum, on the GPU).
    private static func peak(of image: CIImage, in extent: CGRect) -> Float {
        let max = image.applyingFilter("CIAreaMaximum", parameters: [kCIInputExtentKey: CIVector(cgRect: extent)])
        var rgba = [Float](repeating: 0, count: 4)
        context.render(max, toBitmap: &rgba, rowBytes: 16, bounds: CGRect(x: 0, y: 0, width: 1, height: 1),
                       format: .RGBAf, colorSpace: linearSRGB)
        return Swift.max(rgba[0], rgba[1], rgba[2])
    }

    /// An HDR transfer function: a PQ or HLG photo.
    private static func usesHDRTransfer(_ source: CGImageSource) -> Bool {
        guard let image = CGImageSourceCreateImageAtIndex(source, 0, nil), let space = image.colorSpace else { return false }
        return CGColorSpaceUsesITUR_2100TF(space)
    }

    /// Floating-point pixels (OpenEXR, Radiance, float TIFF), which may go
    /// past SDR white.
    private static func isFloat(_ source: CGImageSource) -> Bool {
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        return (properties?[kCGImagePropertyIsFloat] as? Bool) == true
    }

    /// Brightest luminance in the image: unlike the brightest channel, this
    /// stays within 1 for any SDR color, however saturated.
    private static func lumaPeak(of image: CIImage) -> Float {
        let y = CIVector(x: 0.2126, y: 0.7152, z: 0.0722, w: 0)
        let luma = image.applyingFilter("CIColorMatrix", parameters: [
            "inputRVector": y, "inputGVector": y, "inputBVector": y,
        ])
        return peak(of: luma, in: image.extent)
    }

    /// A gain map, Apple's or ISO 21496-1 (HEIC, JPEG, AVIF, JPEG XL).
    private static func hasGainMap(_ source: CGImageSource) -> Bool {
        var gainMaps = [kCGImageAuxiliaryDataTypeHDRGainMap]
        if #available(macOS 15, *) { gainMaps.append(kCGImageAuxiliaryDataTypeISOGainMap) }
        return gainMaps.contains { CGImageSourceCopyAuxiliaryDataInfoAtIndex(source, 0, $0) != nil }
    }

    /// Whether this Mac can write HDR photos (gain maps need macOS 15).
    static var canEncodeHDR: Bool {
        if #available(macOS 15, *) { return true } else { return false }
    }

    /// An edited HDR render (linear extended-sRGB RGBA half floats, rows top
    /// to bottom) as a JPEG with a gain map: an SDR picture every app can show
    /// (tone mapped by macOS), plus the gain map that brings back the HDR
    /// highlights in Photos and other HDR-aware apps. Returns whether the
    /// gain map was written (a render with nothing above SDR white gets none).
    static func encodeHDRJPEG(_ pixels: Data, width: Int, height: Int, quality: Double) throws -> (Data, Bool) {
        guard #available(macOS 15, *) else { throw Failure("Saving HDR photos needs macOS 15 or later.") }
        guard width > 0, height > 0, pixels.count == width * height * 8 else { throw Failure("The HDR render arrived incomplete.") }
        let linear = CIImage(bitmapData: pixels, bytesPerRow: width * 8, size: CGSize(width: width, height: height),
                             format: .RGBAh, colorSpace: linearSRGB)
        let headroom = peak(of: linear, in: linear.extent)
        let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!
        var options: [CIImageRepresentationOption: Any] = [
            CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): min(1, max(0.1, quality)),
        ]
        var sdr = linear
        let isHDR = headroom > 1.01
        if isHDR {
            // The headroom also sizes the gain map's range (macOS 26 can say so).
            var hdr = linear
            if #available(macOS 26, *) { hdr = linear.settingContentHeadroom(headroom) }
            let toneMap = CIFilter.toneMapHeadroom()
            toneMap.inputImage = hdr
            toneMap.sourceHeadroom = headroom
            toneMap.targetHeadroom = 1
            guard let mapped = toneMap.outputImage else { throw Failure("macOS couldn’t make the SDR version.") }
            sdr = mapped
            options[.hdrImage] = hdr
        }
        guard let jpeg = context.jpegRepresentation(of: sdr, colorSpace: sRGB, options: options) else {
            throw Failure("macOS couldn’t write the JPEG.")
        }
        return (jpeg, isHDR)
    }
}

// MARK: - Photo formats

/// The photo files the app opens (File ▸ Open…, arrow-key browsing, the
/// page's Open button: src/utils/photo-formats.ts keeps the same list).
enum PhotoFormats {
    /// Camera RAW files Core Image decodes, iPhone ProRAW (DNG) included.
    static let raw: Set<String> = [
        "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf", "rw2", "raw", "rwl",
        "pef", "srw", "3fr", "fff", "iiq", "erf", "mrw", "dcr", "kdc", "mos", "mef",
    ]
    static let extensions: Set<String> = raw.union([
        "jpg", "jpeg", "png", "tif", "tiff", "heic", "heif", "hif", "avif", "jxl", "webp",
        "exr", "hdr", "psd", "jp2", "bmp", "gif", "svg",
    ])
}

// MARK: - Sharing

/// Photos handed to the macOS share menu are files in a temporary folder,
/// one subfolder per share (AirDrop or Mail may still be reading an earlier
/// one). The folder is emptied at launch.
enum ShareFiles {
    static let folder = FileManager.default.temporaryDirectory.appendingPathComponent("RawRush Share", isDirectory: true)

    static func clear() { try? FileManager.default.removeItem(at: folder) }

    static func save(_ jpeg: Data, named name: String) throws -> URL {
        guard jpeg.starts(with: [0xFF, 0xD8]) else { throw PhotoCodec.Failure("The photo to share arrived incomplete.") }
        var fileName = (name as NSString).lastPathComponent.replacingOccurrences(of: ":", with: "-")
        if fileName.isEmpty || fileName.hasPrefix(".") { fileName = "Photo.jpg" }
        let dir = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent(fileName)
        try jpeg.write(to: file)
        return file
    }
}

// MARK: - Folder browsing (arrow keys)

/// Steps through the image files in the current photo's folder, in Finder's
/// name order. Its state lives on a serial queue, so quick key presses resolve
/// in order and reading a big (or permission-gated) folder never blocks the UI.
final class FolderBrowser {
    enum Outcome { case file(URL), end, unreadable(folder: URL, Error) }


    private let queue = DispatchQueue(label: "RAWEditor.FolderBrowser")
    private var current: URL?

    func setCurrent(_ url: URL) { queue.async { self.current = url } }

    /// The file `step` (±1) away from the last one, or `.end` past either end
    /// of the folder (or with nothing open). Calls back on the main queue.
    func step(_ step: Int, completion: @escaping (Outcome) -> Void) {
        queue.async {
            let outcome = self.resolve(step)
            DispatchQueue.main.async { completion(outcome) }
        }
    }

    private func resolve(_ step: Int) -> Outcome {
        guard let current else { return .end }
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
        let target = step > 0
            ? names.filter { before(name, $0) }.min(by: before)
            : names.filter { before($0, name) }.max(by: before)
        guard let target else { return .end }
        let url = folder.appendingPathComponent(target)
        self.current = url
        return .file(url)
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
    private let queue = DispatchQueue(label: "RawRush.EditSaves")
    private let onWriteError: (Error) -> Void
    /// Recent asked to open a photo: its URL, and whether it's still there.
    private let onOpen: (URL, Bool) -> Void
    /// Photos the app handed to the page, by save name (`<name> [<size>]`):
    /// a photo's save file records where it is, so Recent can open it again.
    private var photoPaths: [String: String] = [:]
    init(onWriteError: @escaping (Error) -> Void, onOpen: @escaping (URL, Bool) -> Void) {
        self.onWriteError = onWriteError
        self.onOpen = onOpen
    }

    func notePhoto(_ url: URL) {
        queue.async {
            guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return }
            self.photoPaths["\(url.lastPathComponent) [\(size)]"] = url.path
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

    /// `<folder>/<file>.json`, with the name made safe for a file name.
    private func fileURL(_ body: [String: Any], in folder: URL = EditSaves.folder) throws -> URL {
        guard var name = body["file"] as? String, !name.isEmpty else { throw CocoaError(.fileNoSuchFile) }
        name = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        while name.hasPrefix(".") { name.removeFirst() }
        while name.utf8.count > 240 { name.removeLast() }
        return folder.appendingPathComponent(name + ".json")
    }

    private func handle(_ op: String, _ body: [String: Any]) throws -> Any {
        let fm = FileManager.default
        switch op {
        case "get":
            let url = try fileURL(body)
            guard fm.fileExists(atPath: url.path) else { return NSNull() }
            return try String(contentsOf: url, encoding: .utf8)
        case "put":
            let url = try fileURL(body)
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
            let url = try fileURL(body)
            guard fm.fileExists(atPath: url.path) else { return false }
            if op == "trash" { try fm.trashItem(at: url, resultingItemURL: nil) } else { try fm.removeItem(at: url) }
            return true
        case "open":
            // Recent: open the photo where its save says it is, as if from Finder.
            guard let path = body["path"] as? String, path.hasPrefix("/") else { throw CocoaError(.fileNoSuchFile) }
            let found = fm.isReadableFile(atPath: path)
            DispatchQueue.main.async { self.onOpen(URL(fileURLWithPath: path), found) }
            return found
        case "recent":
            // The most recently opened or edited, newest first.
            let limit = (body["limit"] as? NSNumber)?.intValue ?? 10
            let key = URLResourceKey.contentModificationDateKey
            guard let urls = try? fm.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: [key],
                                                         options: [.skipsHiddenFiles]) else { return [String]() }
            let dated = urls.filter { $0.pathExtension == "json" }.map {
                ($0, (try? $0.resourceValues(forKeys: [key]).contentModificationDate) ?? .distantPast)
            }
            return dated.sorted { $0.1 > $1.1 }.prefix(limit)
                .compactMap { try? String(contentsOf: $0.0, encoding: .utf8) }
        case "presetList":
            // Every preset's JSON; the page sorts them and reads their names.
            guard let urls = try? fm.contentsOfDirectory(at: Self.presetsFolder, includingPropertiesForKeys: nil,
                                                         options: [.skipsHiddenFiles]) else { return [String]() }
            return urls.filter { $0.pathExtension.lowercased() == "json" }.compactMap { url -> String? in
                guard let json = try? String(contentsOf: url, encoding: .utf8) else { return nil }
                // The file's name is the preset's name, also for files added by hand.
                guard var object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
                else { return nil }
                object["name"] = url.deletingPathExtension().lastPathComponent
                guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
                return String(decoding: data, as: UTF8.self)
            }
        case "presetPut":
            let url = try fileURL(body, in: Self.presetsFolder)
            guard let json = body["json"] as? String else { throw CocoaError(.coderInvalidValue) }
            try fm.createDirectory(at: Self.presetsFolder, withIntermediateDirectories: true)
            try Data(json.utf8).write(to: url, options: .atomic)
            return url.deletingPathExtension().lastPathComponent
        case "presetTrash":
            let url = try fileURL(body, in: Self.presetsFolder)
            guard fm.fileExists(atPath: url.path) else { return false }
            try fm.trashItem(at: url, resultingItemURL: nil)
            return true
        case "presetReveal":
            try fm.createDirectory(at: Self.presetsFolder, withIntermediateDirectories: true)
            DispatchQueue.main.async { NSWorkspace.shared.open(Self.presetsFolder) }
            return true
        default:
            throw CocoaError(.featureUnsupported)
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

// MARK: - Window controller

final class EditorWindowController: NSWindowController, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    let webView: WKWebView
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
        webView = WKWebView(frame: .zero, configuration: config)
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
        schemeHandler.onShare = { [weak self] file, rect in self?.share(file, from: rect) }

        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        // Arrow keys in the page ask for the previous (-1) / next (1) photo.
        webView.configuration.userContentController.add(ScriptMessageRelay { [weak self] body in
            guard let step = (body as? NSNumber)?.intValue, step != 0 else { return }
            self?.browse(step > 0 ? 1 : -1)
        }, name: "rawEditorBrowse")
        let saves = EditSaves(onWriteError: { [weak self] error in self?.reportSaveError(error) },
                              onOpen: { [weak self] url, found in self?.reopen(url, found: found) })
        self.saves = saves
        webView.configuration.userContentController.addScriptMessageHandler(saves, contentWorld: .page, name: "rawRushSaves")
        // What the page can ask of the app (src/raw/native-decode.ts), and how
        // far above SDR white the window's screen can show (src/state/hdr-store.ts).
        let headroom = (window.screen ?? NSScreen.main)?.maximumPotentialExtendedDynamicRangeColorComponentValue ?? 1
        webView.configuration.userContentController.addUserScript(WKUserScript(
            source: "window.__rawRushApp = {decode: true, hdrExport: \(PhotoCodec.canEncodeHDR), share: true, startInViewer: \(startInViewer)}; window.__rawRushScreenInfo = {headroom: \(headroom)};"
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
    func open(_ url: URL, viewer: Bool = false) {
        browser.setCurrent(url)
        load(url, browse: false, viewer: viewer)
    }

    // Arrow keys: the previous/next photo in the current photo's folder.
    func browse(_ step: Int) {
        browser.step(step) { [weak self] outcome in
            guard let self else { return }
            switch outcome {
            case .file(let url): self.load(url, browse: true)
            case .end: break // past either end: nothing happens, as in Photos or Lightroom
            case .unreadable(let folder, let error): self.reportUnreadable(folder, error)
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
    // Notes, Photos…) for the photo with its edits, under the button.
    private var sharePicker: NSSharingServicePicker?
    /// Test runs (`--snapshot`) don't show the menu (it could take the
    /// user's clicks); they report what it would show in the status JSON.
    private(set) var shareReportForTesting = ""

    func share(_ file: URL, from rect: CGRect) {
        // CSS pixels are the web view's points (the page isn't zoomed).
        var anchor = NSRect(x: rect.minX, y: rect.minY, width: max(rect.width, 1), height: max(rect.height, 1))
        if !webView.isFlipped { anchor.origin.y = webView.bounds.height - anchor.maxY }
        let below: NSRectEdge = webView.isFlipped ? .maxY : .minY
        if CommandLine.arguments.contains("--snapshot") {
            let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            shareReportForTesting = "\(file.path) \(size) bytes at [\(Int(anchor.minX)),\(Int(anchor.minY)),\(Int(anchor.width)),\(Int(anchor.height))] in \(Int(webView.bounds.width))x\(Int(webView.bounds.height)) flipped:\(webView.isFlipped)"
            return
        }
        let picker = NSSharingServicePicker(items: [file])
        sharePicker = picker
        picker.show(relativeTo: anchor, of: webView, preferredEdge: below)
    }

    private var saves: EditSaves?

    /// A photo picked in the page's file panel: the arrow keys browse its
    /// folder, and its save file records where it is (for Recent).
    private func picked(_ url: URL) {
        browser.setCurrent(url)
        saves?.notePhoto(url)
    }

    // Recent: open the photo where its save file says it is, as if from
    // Finder. If it isn't there any more, ask where it is now.
    private func reopen(_ url: URL, found: Bool) {
        if found { open(url); return }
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
