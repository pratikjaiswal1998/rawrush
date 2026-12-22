// RawRush — shared by the Mac and iPhone apps: the edited photo as a short
// video, encoded by the system (H.265; Dolby Vision for HDR photos).

import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import VideoToolbox

/// The page can only record H.264 in SDR (MediaRecorder), so in the apps the
/// video is made here instead.
enum VideoEncoder {
    struct Options {
        let width: Int            // of the video
        let height: Int
        let seconds: Double
        let blurBackground: Bool  // else black around the photo
    }

    static let frameRate: Int32 = 30
    private static let bitRate = 25_000_000

    /// `pixels`, rows top to bottom: for `hdr`, linear extended-sRGB RGBA half
    /// floats with highlights up to about 4.9 (HLG's range above SDR white);
    /// otherwise sRGB RGBA bytes. HDR gives 10-bit H.265 in HLG, to which the
    /// encoder adds Dolby Vision metadata (profile 8.4, what iPhones record;
    /// players without Dolby Vision show it as HLG). SDR gives 8-bit H.265.
    static func encode(_ pixels: Data, width: Int, height: Int, hdr: Bool, options: Options) throws -> Data {
        guard width > 0, height > 0, pixels.count == width * height * (hdr ? 8 : 4) else {
            throw PhotoCodec.Failure("The photo for the video arrived incomplete.")
        }
        guard options.width > 0, options.height > 0, options.width <= 4096, options.height <= 4096,
              options.seconds >= 1, options.seconds <= 60 else {
            throw PhotoCodec.Failure("This video size or length isn’t supported.")
        }
        let photo = CIImage(bitmapData: pixels, bytesPerRow: width * (hdr ? 8 : 4), size: CGSize(width: width, height: height),
                            format: hdr ? .RGBAh : .RGBA8,
                            colorSpace: hdr ? PhotoCodec.linearSRGB : CGColorSpace(name: CGColorSpace.sRGB)!)
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("RawRush-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: file) }
        try write(compose(photo, options), hdr: hdr, options: options, to: file)
        return try Data(contentsOf: file)
    }

    /// The photo, whole, in the middle of the video's frame, over a blurred
    /// and darkened copy of itself or black.
    private static func compose(_ photo: CIImage, _ options: Options) -> CIImage {
        let frame = CGRect(x: 0, y: 0, width: options.width, height: options.height)
        func centered(_ scale: CGFloat) -> CIImage {
            let filter = CIFilter.lanczosScaleTransform()
            filter.inputImage = photo.clampedToExtent()
            filter.scale = Float(scale)
            filter.aspectRatio = 1
            let size = CGSize(width: photo.extent.width * scale, height: photo.extent.height * scale)
            return filter.outputImage!
                .cropped(to: CGRect(origin: .zero, size: size))
                .transformed(by: CGAffineTransform(translationX: ((frame.width - size.width) / 2).rounded(),
                                                   y: ((frame.height - size.height) / 2).rounded()))
        }
        let across = frame.width / photo.extent.width, down = frame.height / photo.extent.height
        var background = CIImage(color: .black)
        if options.blurBackground {
            let dim = 0.325 // linear light: 60% as bright in sRGB terms
            background = centered(max(across, down))
                .clampedToExtent()
                .applyingGaussianBlur(sigma: 40 * frame.width / 1080)
                .applyingFilter("CIColorMatrix", parameters: [
                    "inputRVector": CIVector(x: dim, y: 0, z: 0, w: 0),
                    "inputGVector": CIVector(x: 0, y: dim, z: 0, w: 0),
                    "inputBVector": CIVector(x: 0, y: 0, z: dim, w: 0),
                ])
        }
        return centered(min(across, down)).composited(over: background).cropped(to: frame)
    }

    private static func write(_ image: CIImage, hdr: Bool, options: Options, to file: URL) throws {
        let failed = PhotoCodec.Failure("RawRush couldn’t make the video.")
        let writer = try AVAssetWriter(outputURL: file, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true
        var compression: [String: Any] = [
            AVVideoAverageBitRateKey: bitRate,
            AVVideoExpectedSourceFrameRateKey: frameRate,
            AVVideoProfileLevelKey: (hdr ? kVTProfileLevel_HEVC_Main10_AutoLevel : kVTProfileLevel_HEVC_Main_AutoLevel) as String,
        ]
        if hdr {
            compression[kVTCompressionPropertyKey_HDRMetadataInsertionMode as String] = kVTHDRMetadataInsertionMode_Auto as String
        }
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.hevc,
            AVVideoWidthKey: options.width,
            AVVideoHeightKey: options.height,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: hdr ? AVVideoColorPrimaries_ITU_R_2020 : AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: hdr ? AVVideoTransferFunction_ITU_R_2100_HLG : AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: hdr ? AVVideoYCbCrMatrix_ITU_R_2020 : AVVideoYCbCrMatrix_ITU_R_709_2,
            ],
            AVVideoCompressionPropertiesKey: compression,
        ])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: hdr
                ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferWidthKey as String: options.width,
            kCVPixelBufferHeightKey as String: options.height,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
        ])
        guard writer.canAdd(input) else { throw failed }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? failed }
        writer.startSession(atSourceTime: .zero)

        // Every frame is the same picture.
        var made: CVPixelBuffer?
        guard let pool = adaptor.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made) == kCVReturnSuccess,
              let buffer = made else { writer.cancelWriting(); throw failed }
        for (key, value) in [
            (kCVImageBufferColorPrimariesKey, hdr ? kCVImageBufferColorPrimaries_ITU_R_2020 : kCVImageBufferColorPrimaries_ITU_R_709_2),
            (kCVImageBufferTransferFunctionKey, hdr ? kCVImageBufferTransferFunction_ITU_R_2100_HLG : kCVImageBufferTransferFunction_ITU_R_709_2),
            (kCVImageBufferYCbCrMatrixKey, hdr ? kCVImageBufferYCbCrMatrix_ITU_R_2020 : kCVImageBufferYCbCrMatrix_ITU_R_709_2),
        ] { CVBufferSetAttachment(buffer, key, value, .shouldPropagate) }
        // SDR: the color space players give these tags. CGColorSpace.itur_709
        // is the camera curve, which plays back with lifted shadows.
        let space = hdr ? CGColorSpace(name: CGColorSpace.itur_2100_HLG)
            : CVBufferCopyAttachments(buffer, .shouldPropagate)
                .flatMap { CVImageBufferCreateColorSpaceFromAttachments($0)?.takeRetainedValue() }
        PhotoCodec.context.render(image, to: buffer, bounds: image.extent, colorSpace: space ?? CGColorSpace(name: CGColorSpace.sRGB)!)

        for i in 0..<Int64((options.seconds * Double(frameRate)).rounded()) {
            while !input.isReadyForMoreMediaData, writer.status == .writing { usleep(2000) }
            guard writer.status == .writing, adaptor.append(buffer, withPresentationTime: CMTime(value: i, timescale: frameRate)) else {
                let error = writer.error
                writer.cancelWriting()
                throw error ?? failed
            }
        }
        input.markAsFinished()
        let finished = DispatchSemaphore(value: 0)
        writer.finishWriting { finished.signal() }
        finished.wait()
        guard writer.status == .completed else { throw writer.error ?? failed }
    }
}
