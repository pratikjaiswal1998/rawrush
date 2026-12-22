// RawRush — shared by the Mac and iPhone apps: the edited photo as a short
// video, encoded by the system (Dolby Vision, H.265 or H.264).

import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import VideoToolbox

/// The page can only record H.264 in SDR (MediaRecorder), so in the apps the
/// video is made here instead.
enum VideoEncoder {
    enum Codec: String {
        case dolby  // 10-bit H.265, HLG with Dolby Vision metadata
        case hevc   // 8-bit H.265, SDR
        case h264   // 8-bit H.264, SDR, for older devices and apps
    }

    struct Options {
        let codec: Codec
        let width: Int            // of the video
        let height: Int
        let photoX: Double        // the photo's place in it, from the top left
        let photoY: Double
        let photoWidth: Double
        let seconds: Double
        let blurBackground: Bool  // else black around the photo
    }

    static let frameRate: Int32 = 30
    private static let bitRate = 25_000_000

    /// `pixels`, rows top to bottom: RGBA bytes in `colorSpace`, or for nil an
    /// HDR render, linear Display P3 RGBA half floats. Dolby Vision needs HDR
    /// pixels with their highlights within about 4.9 (HLG's range above SDR
    /// white): the encoder adds the metadata to HLG (profile 8.4, what iPhones
    /// record; players without Dolby Vision show it as HLG). For the SDR
    /// formats, HDR pixels are tone mapped like the SDR picture in an HDR JPEG.
    static func encode(_ pixels: Data, width: Int, height: Int, colorSpace: CGColorSpace?, options: Options) throws -> Data {
        let hdr = colorSpace == nil
        guard width > 0, height > 0, pixels.count == width * height * (hdr ? 8 : 4) else {
            throw PhotoCodec.Failure("The photo for the video arrived incomplete.")
        }
        guard options.width > 0, options.height > 0, options.width <= 4096, options.height <= 4096,
              options.seconds >= 1, options.seconds <= 60, options.photoWidth >= 1, options.photoWidth <= 65536,
              options.photoX.isFinite, options.photoY.isFinite, hdr || options.codec != .dolby else {
            throw PhotoCodec.Failure("This video size or length isn’t supported.")
        }
        var photo = CIImage(bitmapData: pixels, bytesPerRow: width * (hdr ? 8 : 4), size: CGSize(width: width, height: height),
                            format: hdr ? .RGBAh : .RGBA8, colorSpace: colorSpace ?? PhotoCodec.linearP3)
        if hdr, options.codec != .dolby {
            let peak = PhotoCodec.peak(of: photo, in: photo.extent)
            if peak > 1.01 { photo = PhotoCodec.toneMappedToSDR(photo, headroom: peak) }
        }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("RawRush-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: file) }
        try write(compose(photo, options), options: options, to: file)
        return try Data(contentsOf: file)
    }

    /// The photo at its place in the video's frame, over a blurred
    /// and darkened copy of itself or black.
    private static func compose(_ photo: CIImage, _ options: Options) -> CIImage {
        let frame = CGRect(x: 0, y: 0, width: options.width, height: options.height)
        func scaled(_ scale: CGFloat, x: CGFloat, top: CGFloat) -> CIImage {
            let filter = CIFilter.lanczosScaleTransform()
            filter.inputImage = photo.clampedToExtent()
            filter.scale = Float(scale)
            filter.aspectRatio = 1
            let size = CGSize(width: photo.extent.width * scale, height: photo.extent.height * scale)
            return filter.outputImage!
                .cropped(to: CGRect(origin: .zero, size: size))
                .transformed(by: CGAffineTransform(translationX: x.rounded(),
                                                   y: (frame.height - top - size.height).rounded()))
        }
        var background = CIImage(color: .black)
        if options.blurBackground {
            let dim = 0.325 // linear light: 60% as bright in sRGB terms
            let cover = max(frame.width / photo.extent.width, frame.height / photo.extent.height)
            background = scaled(cover, x: (frame.width - photo.extent.width * cover) / 2,
                                top: (frame.height - photo.extent.height * cover) / 2)
                .clampedToExtent()
                .applyingGaussianBlur(sigma: 40 * frame.width / 1080)
                .applyingFilter("CIColorMatrix", parameters: [
                    "inputRVector": CIVector(x: dim, y: 0, z: 0, w: 0),
                    "inputGVector": CIVector(x: 0, y: dim, z: 0, w: 0),
                    "inputBVector": CIVector(x: 0, y: 0, z: dim, w: 0),
                ])
        }
        return scaled(options.photoWidth / photo.extent.width, x: options.photoX, top: options.photoY)
            .composited(over: background).cropped(to: frame)
    }

    private static func write(_ image: CIImage, options: Options, to file: URL) throws {
        let hdr = options.codec == .dolby
        let failed = PhotoCodec.Failure("RawRush couldn’t make the video.")
        let writer = try AVAssetWriter(outputURL: file, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true
        let profile = switch options.codec {
        case .dolby: kVTProfileLevel_HEVC_Main10_AutoLevel
        case .hevc: kVTProfileLevel_HEVC_Main_AutoLevel
        case .h264: kVTProfileLevel_H264_High_AutoLevel
        }
        var compression: [String: Any] = [
            AVVideoAverageBitRateKey: bitRate,
            AVVideoExpectedSourceFrameRateKey: frameRate,
            AVVideoProfileLevelKey: profile as String,
        ]
        if hdr {
            compression[kVTCompressionPropertyKey_HDRMetadataInsertionMode as String] = kVTHDRMetadataInsertionMode_Auto as String
        }
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: options.codec == .h264 ? AVVideoCodecType.h264 : AVVideoCodecType.hevc,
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
