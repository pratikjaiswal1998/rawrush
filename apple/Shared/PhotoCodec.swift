// RawRush — shared by the Mac and iPhone apps: photo decoding (every format
// the OS reads, with HDR) and encoding, with Core Image and ImageIO.

import CoreImage
import CoreImage.CIFilterBuiltins
import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

// MARK: - Photo decoding and encoding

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
    /// The page works in Display P3: its SDR renders are Display P3 bytes and
    /// its HDR ones linear Display P3 half floats.
    static let displayP3 = CGColorSpace(name: CGColorSpace.displayP3)!
    static let linearP3 = CGColorSpace(name: CGColorSpace.extendedLinearDisplayP3)!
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
            guard let image = raw.outputImage else { throw Failure("RawRush can’t decode this RAW file.") }
            return try render(image, orientation: orientation, hdrAvailable: true, hdr: wantHDR)
        }
        guard let source, CGImageSourceGetCount(source) > 0 else { throw Failure("RawRush can’t read this kind of photo.") }
        let gainMap = hasGainMap(source)
        var options: [CIImageOption: Any] = [.applyOrientationProperty: true]
        if wantHDR && gainMap { options[.expandToHDR] = true }
        guard var image = CIImage(data: data, options: options) else { throw Failure("RawRush can’t decode this photo.") }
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
    static func toneMappedToSDR(_ image: CIImage, headroom: Float) -> CIImage {
        if #available(macOS 15, iOS 18, *) {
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
    static func peak(of image: CIImage, in extent: CGRect) -> Float {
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
        if #available(macOS 15, iOS 18, *) { gainMaps.append(kCGImageAuxiliaryDataTypeISOGainMap) }
        return gainMaps.contains { CGImageSourceCopyAuxiliaryDataInfoAtIndex(source, 0, $0) != nil }
    }

    /// Whether this device can write HDR photos (gain maps need macOS 15).
    static var canEncodeHDR: Bool {
        if #available(macOS 15, iOS 18, *) { return true } else { return false }
    }

    /// An edited SDR render (RGBA bytes, rows top to bottom) as a JPEG or PNG
    /// in its color space, with the original's details.
    static func encode(_ pixels: Data, width: Int, height: Int, colorSpace: CGColorSpace, as type: UTType,
                       quality: Double, details: PhotoDetails.Properties) throws -> Data {
        guard width > 0, height > 0, pixels.count == width * height * 4, let provider = CGDataProvider(data: pixels as CFData),
              let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                                  space: colorSpace, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                                  provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else {
            throw Failure("The edited photo arrived incomplete.")
        }
        let file = NSMutableData()
        var properties = details
        properties[kCGImageDestinationLossyCompressionQuality] = min(1, max(0.1, quality))
        guard let destination = CGImageDestinationCreateWithData(file, type.identifier as CFString, 1, nil) else {
            throw Failure("RawRush can’t write this kind of photo.")
        }
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw Failure("RawRush couldn’t write the photo.") }
        return file as Data
    }

    /// An edited HDR render (linear Display P3 RGBA half floats, rows top to
    /// bottom) as a JPEG with a gain map: an SDR picture every app can show
    /// (tone mapped by macOS), plus the gain map that brings back the HDR
    /// highlights in Photos and other HDR-aware apps. Display P3, with the
    /// original's details. Returns whether the gain map was written (a render
    /// with nothing above SDR white gets none).
    static func encodeHDRJPEG(_ pixels: Data, width: Int, height: Int, quality: Double,
                              details: PhotoDetails.Properties) throws -> (Data, Bool) {
        guard #available(macOS 15, iOS 18, *) else { throw Failure("Saving HDR photos needs macOS 15 or iOS 18 or later.") }
        guard width > 0, height > 0, pixels.count == width * height * 8 else { throw Failure("The HDR render arrived incomplete.") }
        let linear = CIImage(bitmapData: pixels, bytesPerRow: width * 8, size: CGSize(width: width, height: height),
                             format: .RGBAh, colorSpace: linearP3)
        let headroom = peak(of: linear, in: linear.extent)
        var options: [CIImageRepresentationOption: Any] = [
            CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): min(1, max(0.1, quality)),
        ]
        var sdr = linear
        let isHDR = headroom > 1.01
        if isHDR {
            // The headroom also sizes the gain map's range (macOS 26 can say so).
            var hdr = linear
            if #available(macOS 26, iOS 26, *) { hdr = linear.settingContentHeadroom(headroom) }
            let toneMap = CIFilter.toneMapHeadroom()
            toneMap.inputImage = hdr
            toneMap.sourceHeadroom = headroom
            toneMap.targetHeadroom = 1
            guard let mapped = toneMap.outputImage else { throw Failure("RawRush couldn’t make the SDR version.") }
            sdr = mapped
            options[.hdrImage] = hdr
        }
        guard let jpeg = context.jpegRepresentation(of: sdr.settingProperties(details), colorSpace: displayP3, options: options) else {
            throw Failure("RawRush couldn’t write the JPEG.")
        }
        return (jpeg, isHDR)
    }
}

// MARK: - Photo details

/// What an export keeps of the original photo's details (its metadata):
/// capture date, camera, lens and exposure, location, caption and credit. The
/// app reads them when it decodes a photo and gives the page an id for them,
/// which the page sends along with that photo's exports.
enum PhotoDetails {
    typealias Properties = [CFString: Any]

    /// The photos decoded last, newest at the end. PhotoCodec's queue only.
    nonisolated(unsafe) private static var recent: [(id: String, properties: Properties)] = []

    static func remember(_ photo: Data) -> String {
        let id = UUID().uuidString
        recent.append((id, read(photo)))
        if recent.count > 8 { recent.removeFirst() }
        return id
    }

    static func of(_ id: String) -> Properties { recent.last { $0.id == id }?.properties ?? read(Data()) }

    /// Left out: what describes the original file rather than the photo (its
    /// size, orientation, compression, colors, where the subject and faces
    /// were) and the camera maker's own notes (its gain map, its Live Photo).
    private static func read(_ photo: Data) -> Properties {
        let source = CGImageSourceCreateWithData(photo as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
        let all = source.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? Properties } ?? [:]
        var kept: Properties = [:]
        for group in [kCGImagePropertyGPSDictionary, kCGImagePropertyIPTCDictionary] {
            kept[group] = all[group]
        }
        if var aux = all[kCGImagePropertyExifAuxDictionary] as? Properties {
            aux["Regions" as CFString] = nil // where the faces were
            kept[kCGImagePropertyExifAuxDictionary] = aux
        }
        var exif = all[kCGImagePropertyExifDictionary] as? Properties ?? [:]
        for key in [kCGImagePropertyExifPixelXDimension, kCGImagePropertyExifPixelYDimension, kCGImagePropertyExifSubjectArea,
                    kCGImagePropertyExifSubjectLocation, kCGImagePropertyExifCompressedBitsPerPixel,
                    kCGImagePropertyExifComponentsConfiguration, kCGImagePropertyExifGamma, kCGImagePropertyExifMakerNote] {
            exif[key] = nil
        }
        exif[kCGImagePropertyExifColorSpace] = 0xFFFF // not sRGB: the file's color profile says what
        kept[kCGImagePropertyExifDictionary] = exif
        let tiff = all[kCGImagePropertyTIFFDictionary] as? Properties ?? [:]
        let photoKeys = [kCGImagePropertyTIFFMake, kCGImagePropertyTIFFModel, kCGImagePropertyTIFFSoftware, kCGImagePropertyTIFFDateTime,
                         kCGImagePropertyTIFFArtist, kCGImagePropertyTIFFCopyright, kCGImagePropertyTIFFImageDescription]
        kept[kCGImagePropertyTIFFDictionary] = tiff.filter { photoKeys.contains($0.key) }
        return kept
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

    /// `batch`: the photos shared together, in one folder; two of the same
    /// name (from different folders, or a RAW and its JPEG) both stay.
    static func save(_ jpeg: Data, named name: String, batch: Int? = nil) throws -> URL {
        guard jpeg.starts(with: [0xFF, 0xD8]) else { throw PhotoCodec.Failure("The photo to share arrived incomplete.") }
        var fileName = (name as NSString).lastPathComponent.replacingOccurrences(of: ":", with: "-")
        if fileName.isEmpty || fileName.hasPrefix(".") { fileName = "Photo.jpg" }
        let dir = folder.appendingPathComponent(batch.map(String.init) ?? UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var file = dir.appendingPathComponent(fileName)
        let stem = (fileName as NSString).deletingPathExtension, ext = (fileName as NSString).pathExtension
        var n = 2
        while FileManager.default.fileExists(atPath: file.path) {
            file = dir.appendingPathComponent("\(stem) \(n)").appendingPathExtension(ext)
            n += 1
        }
        try jpeg.write(to: file)
        return file
    }

    /// The photos saved for `batch`, in name order.
    static func batch(_ batch: Int) throws -> [URL] {
        let dir = folder.appendingPathComponent(String(batch), isDirectory: true)
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
        guard !files.isEmpty else { throw CocoaError(.fileNoSuchFile) }
        return files.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    }
}
