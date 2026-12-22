import { downloadBlob } from './file-io'
import { placePhoto, type Framing, type Size } from './video-framing'

/** The video's shape; `original` is the photo's own. */
export type ReelAspect = '9:16' | '1:1' | '4:5' | 'original'

export interface ReelOptions {
  aspect: ReelAspect
  durationSec: number    // 3–10 reasonable
  blurBackground: boolean // Instagram-style blurred fill for letterboxed area
  framing: Framing        // the photo's size and place in the frame
}

// Pick target pixels based on source. We upscale past the Reels minimum
// (1080-wide) only when the source has the pixels to back it — going wider
// on a low-res source just wastes bitrate on upscaled mush. 1440-wide hits
// the Instagram upload sweet spot without triggering their harsher re-encode.
const BASE_ASPECT: Record<Exclude<ReelAspect, 'original'>, Size> = {
  '9:16': { w: 1080, h: 1920 }, // Instagram Reels, TikTok, YouTube Shorts
  '1:1':  { w: 1080, h: 1080 }, // Instagram feed square
  '4:5':  { w: 1080, h: 1350 }, // Instagram feed portrait
}

// Video encoders want even sizes.
const even = (v: number) => 2 * Math.round(v / 2)

/** The photo's own shape, 1080 on its short side (or up to 2886 on the long one). */
function originalDims(src: Size): Size {
  const scale = Math.min(1080 / Math.min(src.w, src.h), 2886 / Math.max(src.w, src.h))
  return { w: src.w * scale, h: src.h * scale }
}

export function targetDims(aspect: ReelAspect, src: Size): Size {
  const base = aspect === 'original' ? originalDims(src) : BASE_ASPECT[aspect]
  // Scale the target up if the source has more than ~1.33x linear resolution
  // to spare (fit-scale of the source). Max 1440-wide to keep file size sane.
  const fitPx = Math.min(src.w / base.w, src.h / base.h)
  if (fitPx >= 1.8) return { w: even(base.w * 1.33), h: even(base.h * 1.33) }
  return { w: even(base.w), h: even(base.h) }
}

/**
 * Try to pick the best MediaRecorder mimeType the browser supports.
 * Priority: MP4/H.264 (Instagram-ready) → WebM/VP9 → WebM/VP8.
 */
function pickRecorderMime(): { mimeType: string; ext: string } {
  // Priority: high-profile H.264 (sharper 1080p) → mid → baseline → VP9 → VP8.
  // Instagram/TikTok re-encode on upload, but giving them a cleaner source
  // avoids generation loss. VP9 tends to look better than H.264 for static
  // content at the same bitrate, so we prefer it over baseline H.264.
  const candidates: { mimeType: string; ext: string }[] = [
    { mimeType: 'video/mp4;codecs=avc1.640028', ext: 'mp4' },  // H.264 High 4.0
    { mimeType: 'video/mp4;codecs=avc1.64001f', ext: 'mp4' },  // H.264 High 3.1
    { mimeType: 'video/mp4;codecs=avc1.4d0028', ext: 'mp4' },  // H.264 Main 4.0
    { mimeType: 'video/mp4;codecs=avc1.4d001f', ext: 'mp4' },  // H.264 Main 3.1
    { mimeType: 'video/webm;codecs=vp9',        ext: 'webm' }, // better than baseline H.264
    { mimeType: 'video/mp4;codecs=avc1.42001f', ext: 'mp4' },  // H.264 Baseline 3.1
    { mimeType: 'video/mp4;codecs=avc1',        ext: 'mp4' },
    { mimeType: 'video/mp4',                    ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp8',        ext: 'webm' },
    { mimeType: 'video/webm',                   ext: 'webm' },
  ]
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c
    }
  }
  return { mimeType: '', ext: 'webm' }
}

// The blurred background is made at this width and scaled up (which hides the
// low resolution), so the blur costs nothing on a phone.
const BLUR_WIDTH = 135
const BLUR_RADIUS = 5 // at BLUR_WIDTH: about a 40 px blur on a 1080-wide video
const BACKGROUND_DIM = 0.4

/** Draws `source` centered, covering all of `ctx`'s canvas. */
function drawCover(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement): void {
  const { width: dw, height: dh } = ctx.canvas
  const scale = Math.max(dw / source.width, dh / source.height)
  const w = source.width * scale
  const h = source.height * scale
  ctx.drawImage(source, (dw - w) / 2, (dh - h) / 2, w, h)
}

/** One box blur along rows (step 4) or columns (step = row bytes), edges repeated. */
function boxBlur(src: Uint8ClampedArray, dst: Uint8ClampedArray, lines: number, lineStep: number, count: number, step: number, r: number): void {
  const size = 2 * r + 1
  for (let line = 0; line < lines; line++) {
    for (let ch = 0; ch < 4; ch++) {
      const start = line * lineStep + ch
      const at = (i: number) => src[start + Math.min(count - 1, Math.max(0, i)) * step]
      let sum = 0
      for (let i = -r; i <= r; i++) sum += at(i)
      for (let i = 0; i < count; i++) {
        dst[start + i * step] = sum / size
        sum += at(i + r + 1) - at(i - r)
      }
    }
  }
}

/**
 * `source` covering a small canvas of the target's shape, blurred. Done on
 * the pixels because WebKit (the Mac and iPhone apps, Safari) has no canvas
 * `filter`: it ignores the setting and draws the photo sharp.
 */
function blurredCover(source: HTMLCanvasElement, dw: number, dh: number): HTMLCanvasElement {
  const small = document.createElement('canvas')
  small.width = BLUR_WIDTH
  small.height = Math.round((BLUR_WIDTH * dh) / dw)
  const ctx = small.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  drawCover(ctx, source)
  const { width, height } = small
  const image = ctx.getImageData(0, 0, width, height)
  const other = new Uint8ClampedArray(image.data.length)
  // Three box blurs each way come close to a Gaussian one.
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(image.data, other, height, width * 4, width, 4, BLUR_RADIUS)
    boxBlur(other, image.data, width, 4, height, width * 4, BLUR_RADIUS)
  }
  ctx.putImageData(image, 0, 0)
  return small
}

/**
 * Paint the source image into a target canvas sized for the chosen aspect.
 * The source goes where `framing` puts it; the negative space is
 * filled with a blurred, darkened copy of the source (the standard Insta-style
 * background fill) or solid black if blurBackground is false.
 */
function composeReelFrame(
  dest: HTMLCanvasElement,
  source: HTMLCanvasElement,
  blurBackground: boolean,
  framing: Framing,
): void {
  const ctx = dest.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const { width: dw, height: dh } = dest

  // Background
  if (blurBackground) {
    ctx.drawImage(blurredCover(source, dw, dh), 0, 0, dw, dh)
    ctx.fillStyle = `rgba(0, 0, 0, ${BACKGROUND_DIM})`
  } else {
    ctx.fillStyle = '#000'
  }
  ctx.fillRect(0, 0, dw, dh)

  const photo = placePhoto({ w: dw, h: dh }, { w: source.width, h: source.height }, framing)
  ctx.drawImage(source, photo.x, photo.y, photo.w, photo.h)
}

/**
 * Encode a still image as a short video file, suitable for Instagram
 * Reels / TikTok / Shorts upload.
 *
 * The frame is composed once, then drawn on the target canvas, which
 * feeds MediaRecorder via captureStream(). Every animation frame we redraw
 * the same frame so the captured stream keeps advancing — some browsers
 * will stop emitting frames on a static canvas otherwise.
 */
export async function exportReelVideo(
  sourceCanvas: HTMLCanvasElement,
  options: ReelOptions,
  baseName = 'reel',
): Promise<void> {
  const { w, h } = targetDims(options.aspect, { w: sourceCanvas.width, h: sourceCanvas.height })
  const target = document.createElement('canvas')
  target.width = w
  target.height = h
  const frame = document.createElement('canvas')
  frame.width = w
  frame.height = h
  composeReelFrame(frame, sourceCanvas, options.blurBackground, options.framing)
  const tctx = target.getContext('2d')!
  tctx.drawImage(frame, 0, 0)

  const { mimeType, ext } = pickRecorderMime()
  if (!mimeType) {
    throw new Error('This browser does not support MediaRecorder video export')
  }

  // Lower fps for a still-image reel — fewer frames means each one gets
  // a bigger slice of the bitrate budget. Instagram plays back at whatever
  // fps the file carries, so 24fps is safe. Also tighter keyframe cadence
  // (MediaRecorder.start() chunk size) means each segment starts with an
  // I-frame, keeping quality high across the whole clip.
  const stream = target.captureStream(24)
  const recorder = new MediaRecorder(stream, {
    mimeType,
    // 20 Mbps at 1080p for a static image is effectively transparent —
    // previous 8 Mbps caused visible H.264 blocking on smooth gradients,
    // especially with the blurred background fill.
    videoBitsPerSecond: 20_000_000,
  })
  const chunks: Blob[] = []

  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }

  const done = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve()
    recorder.onerror = (e) => reject(new Error(`Recorder error: ${(e as any).error?.message ?? e}`))
  })

  // Tickle the canvas on every frame so captureStream has something to pull.
  // Without this, some browsers emit a single frame and then go quiet.
  let tickleHandle: number | null = null
  const tickle = () => {
    tctx.drawImage(frame, 0, 0)
    tickleHandle = requestAnimationFrame(tickle)
  }
  tickle()

  recorder.start(100)
  await new Promise((r) => setTimeout(r, options.durationSec * 1000))
  recorder.stop()
  if (tickleHandle !== null) cancelAnimationFrame(tickleHandle)
  await done

  const blob = new Blob(chunks, { type: mimeType.split(';')[0] })
  downloadBlob(blob, `${baseName}_v1.${ext}`)
}

/** Expose the ext that will actually be produced, for UI labelling */
export function getReelFileExt(): string {
  return pickRecorderMime().ext
}
