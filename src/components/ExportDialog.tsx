import { useEffect, useRef, useState } from 'react'
import { useEditorStore } from '../state/editor-store'
import { getPipeline } from './Canvas'
import { downloadBlob, exportImage, type ImageFormat } from '../utils/file-io'
import { encodeHdrJpeg, encodeVideo, hasNativeVideo, VIDEO_HEADROOM, type VideoCodec } from '../raw/native-decode'
import { useHdrStore } from '../state/hdr-store'
import { exportReelVideo, getReelFileExt, targetDims, type ReelAspect } from '../utils/video-export'
import { clampFraming, fillZoom, FIT, MAX_ZOOM, MIN_ZOOM, placePhoto, type Framing } from '../utils/video-framing'
import { VideoFramer } from './VideoFramer'

const FORMAT_LABEL: Record<ImageFormat, string> = {
  jpeg: 'JPEG',
  png: 'PNG',
  webp: 'WebP',
}

const REEL_ASPECTS: { value: ReelAspect; label: string; hint: string }[] = [
  { value: '9:16', label: '9:16', hint: 'Reels, TikTok, Shorts' },
  { value: '4:5',  label: '4:5',  hint: 'Instagram feed portrait' },
  { value: '1:1',  label: '1:1',  hint: 'Instagram feed square' },
  { value: 'original', label: 'Original', hint: "The photo's own shape, with nothing around it" },
]

const CODEC_LABEL: Record<VideoCodec, string> = { dolby: 'Dolby Vision', hevc: 'H.265', h264: 'H.264' }
const CODEC_HINT: Record<VideoCodec, string> = {
  dolby: 'HDR, as iPhones record. Best on iPhones and HDR screens.',
  hevc: 'Standard brightness, small file. Plays on most recent devices.',
  h264: 'Standard brightness. Plays everywhere, larger file.',
}

export function ExportDialog({ showAll = false }: { showAll?: boolean }) {
  const activeTab = useEditorStore((s) => s.activeTab)
  const adjustments = useEditorStore((s) => s.adjustments)
  const masks = useEditorStore((s) => s.masks)
  const originalImage = useEditorStore((s) => s.originalImage)
  const fileName = useEditorStore((s) => s.fileName)
  const imageWidth = useEditorStore((s) => s.imageWidth)
  const imageHeight = useEditorStore((s) => s.imageHeight)
  const rotation = useEditorStore((s) => s.rotation)
  const hdrDecoded = useHdrStore((s) => s.decoded)

  const [format, setFormat] = useState<ImageFormat>('jpeg')
  const [quality, setQuality] = useState(92)
  const [reelAspect, setReelAspect] = useState<ReelAspect>('9:16')
  const [reelDuration, setReelDuration] = useState(3)
  const [blurBg, setBlurBg] = useState(true)
  const [codecChoice, setCodecChoice] = useState<VideoCodec | null>(null) // null = the best for the photo
  const [placed, setPlaced] = useState<{ key: string; framing: Framing } | null>(null)
  const [keepHdr, setKeepHdr] = useState(true)
  const [videoOpen, setVideoOpen] = useState(false)
  const [busy, setBusy] = useState<null | 'image' | 'video'>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const previewDebounce = useRef<number | null>(null)

  const isVisible = showAll || activeTab === 'export'

  // Regenerate the thumbnail from the renderer's last frame whenever the
  // edit changes and the panel is visible. Debounced so dragging a slider
  // doesn't spam.
  useEffect(() => {
    if (!isVisible || !originalImage) return
    if (previewDebounce.current) window.clearTimeout(previewDebounce.current)
    let stale = false
    previewDebounce.current = window.setTimeout(() => {
      getPipeline()?.previewDataUrl(960)
        .then((url) => { if (!stale && url) setPreviewUrl(url) })
        .catch(() => { /* keep the previous preview */ })
    }, 200)
    return () => {
      stale = true
      if (previewDebounce.current) window.clearTimeout(previewDebounce.current)
    }
  }, [isVisible, originalImage, adjustments, masks, rotation, hdrDecoded])

  if (!isVisible) return null

  const baseName = fileName ? fileName.replace(/\.[^.]+$/, '') : 'edited'

  const maskLayerAdjustments = () => masks.filter((m) => m.enabled).map((m) => m.adjustments)

  // Render the full-res canvas on demand (SDR: an HDR photo's highlights are
  // fitted into SDR). Shared by image and video paths.
  const renderFullRes = async (): Promise<HTMLCanvasElement | null> => {
    const pipeline = getPipeline()
    if (!pipeline || !originalImage) return null
    return pipeline.renderFullRes(adjustments, maskLayerAdjustments(), rotation, {
      hdr: hdrDecoded, display: false, headroom: 1,
    })
  }

  // An HDR JPEG (with a gain map) needs the HDR version of the photo on
  // screen, the WebGPU renderer, and the Mac app on macOS 15 or later.
  const hdrExportReady = hdrDecoded && !!window.__rawRushApp?.hdrExport && !!getPipeline()?.renderFullResHdr
  const exportHdr = format === 'jpeg' && keepHdr && hdrExportReady

  const handleDownloadImage = async () => {
    setBusy('image')
    try {
      const pipeline = getPipeline()
      if (exportHdr && pipeline?.renderFullResHdr) {
        const hdr = await pipeline.renderFullResHdr(adjustments, maskLayerAdjustments(), rotation)
        const blob = await encodeHdrJpeg(hdr.data, hdr.width, hdr.height, quality / 100)
        downloadBlob(blob, `${baseName}_v1.jpg`)
        return
      }
      const canvas = await renderFullRes()
      if (!canvas) throw new Error('No image loaded')
      await exportImage(canvas, format, quality, baseName)
    } catch (e) {
      alert(`Export failed: ${e instanceof Error ? e.message : e}`)
    } finally {
      setBusy(null)
    }
  }

  // The photo's size and place in the video go back to "whole photo, centered"
  // for another photo, rotation or shape.
  const photoSize = rotation % 180 === 0 ? { w: imageWidth, h: imageHeight } : { w: imageHeight, h: imageWidth }
  const frameSize = targetDims(reelAspect, photoSize.w > 0 ? photoSize : { w: 3, h: 4 })
  const placeKey = [fileName, imageWidth, imageHeight, rotation, reelAspect].join('|')
  const framing = placed?.key === placeKey ? placed.framing : FIT
  const setFraming = (next: Framing) => setPlaced({ key: placeKey, framing: clampFraming(frameSize, photoSize, next) })

  // Dolby Vision is made from an HDR photo's HDR render.
  const videoHdr = hdrDecoded && hasNativeVideo() && !!getPipeline()?.renderFullResHdr

  const codecs: VideoCodec[] = videoHdr ? ['dolby', 'hevc', 'h264'] : ['hevc', 'h264']
  const codec = codecChoice && codecs.includes(codecChoice) ? codecChoice : codecs[0]

  const renderForVideo = async () => {
    const pipeline = getPipeline()
    if (videoHdr && pipeline?.renderFullResHdr) {
      return pipeline.renderFullResHdr(adjustments, maskLayerAdjustments(), rotation, codec === 'dolby' ? VIDEO_HEADROOM : undefined)
    }
    const canvas = await renderFullRes()
    if (!canvas) return null
    // A WebGL canvas can't be read back directly: copy it to a 2D one.
    const { width, height } = canvas
    const copy = document.createElement('canvas')
    copy.width = width
    copy.height = height
    const ctx = copy.getContext('2d')!
    ctx.drawImage(canvas, 0, 0)
    return { data: ctx.getImageData(0, 0, width, height).data, width, height }
  }

  const handleDownloadReel = async () => {
    setBusy('video')
    try {
      if (hasNativeVideo()) {
        const photo = await renderForVideo()
        if (!photo) throw new Error('No image loaded')
        const size = { w: photo.width, h: photo.height }
        const frame = targetDims(reelAspect, size)
        const blob = await encodeVideo(photo, {
          width: frame.w, height: frame.h, seconds: reelDuration, blur: blurBg, codec,
          rect: placePhoto(frame, size, framing),
        })
        downloadBlob(blob, `${baseName}_v1.mp4`)
        return
      }
      const canvas = await renderFullRes()
      if (!canvas) throw new Error('No image loaded')
      await exportReelVideo(canvas, {
        aspect: reelAspect,
        durationSec: reelDuration,
        blurBackground: blurBg,
        framing,
      }, baseName)
    } catch (e) {
      alert(`Reel export failed: ${e instanceof Error ? e.message : e}`)
    } finally {
      setBusy(null)
    }
  }

  // Rough size estimate: 3 bytes/px for lossless → scaled by quality factor for lossy
  const rawBytes = imageWidth * imageHeight * 3
  const estKb = format === 'png'
    ? Math.round(rawBytes / 1024 * 0.7)   // PNG compression ~30%
    : Math.round((rawBytes * quality) / 100 / 1024 / 6)

  // The iPhone app: saving the photo comes first, and the video options stay
  // folded away so its button isn't taken for the photo's.
  const ios = window.__rawRushApp?.platform === 'ios'
  const photoLabel = `${exportHdr ? 'HDR ' : ''}${FORMAT_LABEL[format]}`

  const videoName = reelAspect === 'original' ? 'video' : `${reelAspect} video`

  return (
    <div className={`export-panel${ios ? ' export-panel--ios' : ''}`}>
      {/* Live preview */}
      <div className="export-preview">
        {previewUrl ? (
          <img src={previewUrl} alt="Export preview" className="export-preview-img" />
        ) : (
          <div className="export-preview-empty">No image loaded</div>
        )}
      </div>

      {/* IMAGE EXPORT */}
      <div className="export-section">
        <div className="export-section-title">{ios ? 'Photo' : 'Image'}</div>

        {/* Format segmented control */}
        <div className="export-format-tabs" role="tablist">
          {(Object.keys(FORMAT_LABEL) as ImageFormat[]).map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={format === f}
              className={`export-format-tab ${format === f ? 'active' : ''}`}
              onClick={() => setFormat(f)}
              disabled={busy !== null}
            >
              {FORMAT_LABEL[f]}
            </button>
          ))}
        </div>

        {/* Quality (hidden for PNG — it's lossless) */}
        {format !== 'png' && (
          <div className="slider-row">
            <div className="slider-header">
              <span className="slider-label">Quality</span>
              <span className="slider-value">{quality}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              step={1}
              value={quality}
              onChange={(e) => setQuality(parseInt(e.target.value))}
              className="slider-input"
              disabled={busy !== null}
            />
          </div>
        )}

        {format === 'jpeg' && hdrExportReady && (
          <label className="export-checkbox" title="Saves an SDR JPEG every app can show, plus a gain map that brings back the HDR highlights in Photos and other HDR-aware apps">
            <input
              type="checkbox"
              checked={keepHdr}
              onChange={(e) => setKeepHdr(e.target.checked)}
              disabled={busy !== null}
            />
            <span>HDR (gain map)</span>
          </label>
        )}

        <div className="export-info">
          <div className="export-info-row">
            <span>Dimensions</span>
            <span>{rotation % 180 === 0 ? `${imageWidth} × ${imageHeight}` : `${imageHeight} × ${imageWidth}`}</span>
          </div>
          <div className="export-info-row">
            <span>Est. size</span>
            <span>~{estKb > 1024 ? `${(estKb / 1024).toFixed(1)} MB` : `${estKb} KB`}</span>
          </div>
        </div>

        <button
          className="export-btn primary export-save"
          onClick={handleDownloadImage}
          disabled={busy !== null || !originalImage}
        >
          {busy === 'image' ? 'Rendering…' : ios ? `Save photo (${photoLabel})` : `Download ${photoLabel}`}
        </button>
      </div>

      {/* VIDEO EXPORT — Reels / Shorts / TikTok */}
      <div className="export-section">
        {ios ? (
          <button
            className="export-section-toggle"
            aria-expanded={videoOpen}
            onClick={() => setVideoOpen(!videoOpen)}
            disabled={busy !== null}
          >
            <span>Make a video</span>
            <span aria-hidden="true">{videoOpen ? '▾' : '▸'}</span>
          </button>
        ) : (
          <div className="export-section-title">Video / Reel</div>
        )}

        {(!ios || videoOpen) && (<>
        <span className="slider-label">Shape</span>
        <div className="export-format-tabs" role="tablist">
          {REEL_ASPECTS.map((a) => (
            <button
              key={a.value}
              role="tab"
              aria-selected={reelAspect === a.value}
              className={`export-format-tab ${reelAspect === a.value ? 'active' : ''}`}
              onClick={() => setReelAspect(a.value)}
              disabled={busy !== null}
              title={a.hint}
            >
              {a.label}
            </button>
          ))}
        </div>

        {/* The frame with the photo in it: drag to move, pinch to resize */}
        <VideoFramer
          src={previewUrl}
          photo={photoSize.w > 0 ? photoSize : frameSize}
          frame={frameSize}
          framing={framing}
          blurBackground={blurBg}
          disabled={busy !== null || !originalImage}
          onChange={setFraming}
        />
        <div className="export-hint">Drag to move the photo, pinch to resize it.</div>

        <div className="slider-row">
          <div className="slider-header">
            <span className="slider-label">Size</span>
            <span className="video-size-buttons">
              <button onClick={() => setFraming(FIT)} disabled={busy !== null || !originalImage}>Fit</button>
              <button
                onClick={() => setFraming({ zoom: fillZoom(frameSize, photoSize), x: 0, y: 0 })}
                disabled={busy !== null || !originalImage}
              >
                Fill
              </button>
              <span className="slider-value">{Math.round(framing.zoom * 100)}%</span>
            </span>
          </div>
          <input
            type="range"
            min={MIN_ZOOM * 100}
            max={MAX_ZOOM * 100}
            step={1}
            value={Math.round(framing.zoom * 100)}
            onChange={(e) => setFraming({ ...framing, zoom: parseInt(e.target.value) / 100 })}
            className="slider-input"
            aria-label="Photo size in the video"
            disabled={busy !== null || !originalImage}
          />
        </div>

        {hasNativeVideo() && (<>
          <span className="slider-label">Format</span>
          <div className="export-format-tabs" role="tablist">
            {codecs.map((c) => (
              <button
                key={c}
                role="tab"
                aria-selected={codec === c}
                className={`export-format-tab ${codec === c ? 'active' : ''}`}
                onClick={() => setCodecChoice(c)}
                disabled={busy !== null}
              >
                {CODEC_LABEL[c]}
              </button>
            ))}
          </div>
        </>)}

        <div className="slider-row">
          <div className="slider-header">
            <span className="slider-label">Duration</span>
            <span className="slider-value">{reelDuration}s</span>
          </div>
          <input
            type="range"
            min={3}
            max={10}
            step={1}
            value={reelDuration}
            onChange={(e) => setReelDuration(parseInt(e.target.value))}
            className="slider-input"
            disabled={busy !== null}
          />
        </div>

        <label className="export-checkbox">
          <input
            type="checkbox"
            checked={blurBg}
            onChange={(e) => setBlurBg(e.target.checked)}
            disabled={busy !== null}
          />
          <span>Blurred background fill</span>
        </label>

        <div className="export-hint">
          {hasNativeVideo()
            ? <><strong>{CODEC_LABEL[codec]}</strong>: {CODEC_HINT[codec]}</>
            : <>Exports as <strong>{getReelFileExt().toUpperCase()}</strong>. Works on phones and Insta/TikTok upload.</>}
        </div>

        <button
          className="export-btn secondary"
          onClick={handleDownloadReel}
          disabled={busy !== null || !originalImage}
        >
          {busy === 'video' ? 'Making the video…' : ios ? `Save as ${videoName}` : `Download as ${videoName}`}
        </button>
        </>)}
      </div>
    </div>
  )
}
