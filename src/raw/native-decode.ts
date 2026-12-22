import type { HdrRender, SdrRender } from '../engine/renderer'
import type { ImagePixels } from '../state/types'

/** A decoded photo, ready for the renderer. */
export interface DecodedImage {
  data: ImagePixels
  width: number
  height: number
  /** EXIF orientation the editor still applies as a rotation (1 = upright). */
  orientation: number
  /** The photo has an HDR version (RAW, gain map, HDR color space). */
  hdrAvailable: boolean
  /** `data` is that HDR version. */
  hdr: boolean
  /** Brightest value in `data` (1 = SDR white). */
  peak: number
  /** The app's id for the photo's details (capture date, camera, lens,
   *  location…), which its exports keep. */
  details?: string
}

/** Running inside one of the apps, which decode and encode photos with the OS (Core Image). */
export const hasNativeDecoder = (): boolean => !!window.__rawRushApp?.decode

// Photos the app served from disk (Finder, File ▸ Open…, arrow keys), by the
// app's file token: the app decodes those from disk, so their bytes needn't
// make the round trip through the page (and a very large one, such as a
// 290 MB TIFF, can't be read back from the page at all).
const appFiles = new WeakMap<File, string>()

/** Notes that `file` is the one the app serves at `url` (`/__external/<token>`). */
export function rememberAppFile(file: File, url: string): void {
  const token = url.split('/__external/')[1]
  if (token) appFiles.set(file, token)
}

/**
 * Decodes a photo with macOS: every RAW it supports, iPhone ProRAW's JPEG XL
 * included, and with `hdr` the photo's HDR version where it has one. The app
 * answers linear extended-sRGB RGBA half floats (apple/Shared/PhotoCodec.swift).
 */
export async function decodeNatively(file: File, hdr: boolean): Promise<DecodedImage> {
  const query = `name=${encodeURIComponent(file.name)}&hdr=${hdr ? 1 : 0}`
  const token = appFiles.get(file)
  let res = token
    ? await fetch(`/__decode?${query}&src=${encodeURIComponent(token)}`, { method: 'POST' })
    : null
  if (!res || res.status === 404) {
    // Send the bytes (the app no longer knows the file). The body must be an
    // ArrayBuffer: a Blob body reaches the app empty.
    res = await fetch(`/__decode?${query}`, { method: 'POST', body: await file.arrayBuffer() })
  }
  if (!res.ok) throw new Error((await res.text()) || `decoder answered ${res.status}`)
  const width = Number(res.headers.get('X-Width'))
  const height = Number(res.headers.get('X-Height'))
  const buffer = await res.arrayBuffer()
  if (!(width > 0 && height > 0) || buffer.byteLength !== width * height * 8) {
    throw new Error('decoder answered an incomplete image')
  }
  return {
    data: new Uint16Array(buffer),
    width,
    height,
    orientation: Number(res.headers.get('X-Orientation')) || 1,
    hdrAvailable: res.headers.get('X-HDR-Available') === '1',
    hdr: res.headers.get('X-HDR') === '1',
    peak: Number(res.headers.get('X-Peak')) || 1,
    details: res.headers.get('X-Details') ?? undefined,
  }
}

// An ArrayBuffer body (a Blob one reaches the app empty), copied only if
// `data` is part of a bigger buffer.
function bodyOf(data: Uint16Array | Uint8ClampedArray): ArrayBuffer {
  const whole = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
  return (whole ? data.buffer : data.slice().buffer) as ArrayBuffer
}

// The details of the photo on screen (DecodedImage.details).
let shownDetails = ''

/** Notes which photo's details the exports keep from now on. */
export function exportDetailsOf(photo: DecodedImage): void {
  shownDetails = photo.details ?? ''
}

async function encode(path: string, query: Record<string, string | number>, body: ArrayBuffer, type: string): Promise<Blob> {
  const params = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))
  const res = await fetch(`${path}?${params}`, { method: 'POST', body })
  if (!res.ok) throw new Error((await res.text()) || `encoder answered ${res.status}`)
  return new Blob([await res.arrayBuffer()], { type })
}

/** Writes an SDR render as a JPEG or PNG in its color space, with the photo's
 *  details (the apps). `quality` is 0 to 1. */
export function encodePhoto(photo: SdrRender, format: 'jpeg' | 'png', quality: number): Promise<Blob> {
  const { data, width, height, colorSpace } = photo
  return encode('/__encode', { w: width, h: height, space: colorSpace, format, quality, details: shownDetails }, bodyOf(data), `image/${format}`)
}

/** Writes a JPEG of `sdr` with a gain map that turns it into `hdr`, the same
 *  picture in HDR, and with the photo's details (the Mac app on macOS 15+, the
 *  iPhone app). `quality` is 0 to 1. */
export function encodeHdrJpeg(hdr: HdrRender, sdr: SdrRender, quality: number): Promise<Blob> {
  const body = new Uint8Array(hdr.data.byteLength + sdr.data.byteLength)
  body.set(new Uint8Array(hdr.data.buffer, hdr.data.byteOffset, hdr.data.byteLength))
  body.set(sdr.data, hdr.data.byteLength)
  return encode('/__encode-hdr', { w: hdr.width, h: hdr.height, space: sdr.colorSpace, quality, details: shownDetails }, body.buffer, 'image/jpeg')
}

/** How far above SDR white an HLG (Dolby Vision) video goes: 1000 / 203 nits. */
export const VIDEO_HEADROOM = 4.9

/** Dolby Vision (10-bit H.265, HDR photos only), or SDR H.265 or H.264. */
export type VideoCodec = 'dolby' | 'hevc' | 'h264'

/** The apps encode videos themselves (a browser can only record its own formats). */
export const hasNativeVideo = (): boolean => !!window.__rawRushApp?.video

/**
 * Makes a video of the photo with the app (apple/Shared/VideoEncoder.swift).
 * `photo`: for Dolby Vision an HDR render within VIDEO_HEADROOM, else an SDR
 * one. `rect` is the photo's place in the video's frame, in its pixels from
 * the top left.
 */
export function encodeVideo(
  photo: HdrRender | SdrRender,
  video: { width: number; height: number; seconds: number; blur: boolean; codec: VideoCodec; rect: { x: number; y: number; w: number } },
): Promise<Blob> {
  return encode('/__encode-video', {
    w: photo.width, h: photo.height, ...('colorSpace' in photo ? { hdr: 0, space: photo.colorSpace } : { hdr: 1 }),
    vw: video.width, vh: video.height, seconds: video.seconds, blur: video.blur ? 1 : 0,
    codec: video.codec, px: video.rect.x, py: video.rect.y, pw: video.rect.w,
  }, bodyOf(photo.data), 'video/mp4')
}
