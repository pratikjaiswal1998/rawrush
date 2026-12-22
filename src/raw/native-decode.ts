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
}

/** Running inside the Mac app, which decodes photos with macOS (Core Image). */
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
  }
}

/**
 * Writes an HDR render as a JPEG with a gain map (the Mac app on macOS 15+,
 * the iPhone app). Without `gainMap`, only the SDR picture in it.
 */
export async function encodeHdrJpeg(
  data: Uint16Array, width: number, height: number, quality: number, gainMap = true,
): Promise<Blob> {
  // An ArrayBuffer body (a Blob one reaches the app empty), copied only if
  // `data` is part of a bigger buffer.
  const whole = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
  const body = (whole ? data.buffer : data.slice().buffer) as ArrayBuffer
  const res = await fetch(`/__encode-hdr?w=${width}&h=${height}&quality=${quality}&gainmap=${gainMap ? 1 : 0}`, { method: 'POST', body })
  if (!res.ok) throw new Error((await res.text()) || `encoder answered ${res.status}`)
  return new Blob([await res.arrayBuffer()], { type: 'image/jpeg' })
}

/**
 * An HDR render as the SDR picture its HDR JPEG shows (same tone mapping), on
 * a canvas: a video made from it matches the exported photo.
 */
export async function hdrToSdrCanvas(data: Uint16Array, width: number, height: number): Promise<HTMLCanvasElement> {
  const picture = await createImageBitmap(await encodeHdrJpeg(data, width, height, 1, false))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d')!.drawImage(picture, 0, 0)
  picture.close()
  return canvas
}
