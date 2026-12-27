import type { ImagePixels } from '../state/types'
import { useEditorStore } from '../state/editor-store'
import { useHdrStore, wantHdr } from '../state/hdr-store'
import { SRGB_TO_LINEAR_LUT } from './dng-parser'
import { decodeNatively, exportDetailsOf, hasNativeDecoder, type DecodedImage } from './native-decode'
import type { WorkerResponse } from './raw-worker'

// Opening a photo: the Mac app decodes it with macOS (native-decode.ts);
// elsewhere, or if that fails, the page's own decoders do (raw-worker.ts,
// then the main thread).

// Module-level worker instance (reused across opens)
let rawWorker: Worker | null = null

function getRawWorker(): Worker {
  if (!rawWorker) {
    rawWorker = new Worker(new URL('./raw-worker.ts', import.meta.url), { type: 'module' })
  }
  return rawWorker
}

const WORKER_TIMEOUT = 30_000 // 30s timeout

// The worker takes one photo at a time (its reply doesn't say which it is), and
// a photo can be opened while the liked ones are being prepared for sharing.
let workerTurn: Promise<unknown> = Promise.resolve()

function processFileInWorker(file: File): ReturnType<typeof workerDecode> {
  const run = workerTurn.then(() => workerDecode(file))
  workerTurn = run.catch(() => {})
  return run
}

function workerDecode(file: File): Promise<{ data: ImagePixels; width: number; height: number; orientation: number }> {
  return new Promise((resolve, reject) => {
    const worker = getRawWorker()
    // On timeout, kill the worker: otherwise it keeps decoding in the
    // background (burning CPU and holding hundreds of MB) while the
    // main-thread fallback runs, and its late reply could be mistaken for the
    // answer to the next open. A fresh worker is created on the next open.
    const discardWorker = () => {
      worker.terminate()
      if (rawWorker === worker) rawWorker = null
    }
    const timer = setTimeout(() => {
      discardWorker()
      reject(new Error('timeout'))
    }, WORKER_TIMEOUT)

    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      clearTimeout(timer)
      if ('error' in e.data) {
        reject(new Error(e.data.error))
      } else {
        resolve(e.data)
      }
    }
    worker.onerror = (err) => {
      clearTimeout(timer)
      discardWorker()
      reject(new Error(err.message || 'Worker error'))
    }
    file.arrayBuffer().then((buffer) => {
      worker.postMessage({ buffer, fileName: file.name }, [buffer])
    }).catch((err) => { clearTimeout(timer); reject(err) })
  })
}

// Main-thread fallback for when the worker fails or times out
const MAX_PIXELS = 8_000_000
async function processFileOnMainThread(file: File): Promise<{ data: ImagePixels; width: number; height: number; orientation: number }> {
  const blob = new Blob([await file.arrayBuffer()], { type: file.type })
  const bitmap = await createImageBitmap(blob)
  let w = bitmap.width
  let h = bitmap.height

  if (w * h > MAX_PIXELS) {
    const scale = Math.sqrt(MAX_PIXELS / (w * h))
    w = Math.round(w * scale)
    h = Math.round(h * scale)
  }

  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(bitmap, 0, 0, w, h)
  bitmap.close()
  const imgData = ctx.getImageData(0, 0, w, h)
  const pixels = imgData.data
  const lut = SRGB_TO_LINEAR_LUT

  const floats = new Float32Array(w * h * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    floats[i] = lut[pixels[i]]
    floats[i + 1] = lut[pixels[i + 1]]
    floats[i + 2] = lut[pixels[i + 2]]
    floats[i + 3] = 1.0
  }

  return { data: floats, width: w, height: h, orientation: 1 }
}

/** The rotation (degrees) an EXIF orientation asks for. */
export function exifOrientationToRotation(orientation: number): number {
  switch (orientation) {
    case 3: return 180
    case 6: return 90
    case 8: return 270
    default: return 0
  }
}

/** Decodes a photo: its HDR version when HDR is on and it has one. */
export async function decodePhoto(file: File): Promise<DecodedImage> {
  if (hasNativeDecoder()) {
    try {
      return await decodeNatively(file, wantHdr(useHdrStore.getState()))
    } catch (e) {
      console.warn('macOS could not decode this photo, trying the built-in decoders:', e)
    }
  }
  let result: { data: ImagePixels; width: number; height: number; orientation: number }
  try {
    result = await processFileInWorker(file)
  } catch {
    // Worker failed or timed out — fall back to main thread
    result = await processFileOnMainThread(file)
  }
  return { ...result, hdrAvailable: false, hdr: false, peak: 1 }
}

// The photo on screen, kept to switch between its HDR and SDR versions.
let shownFile: File | null = null

/** Call right before putting a decoded photo in the editor store. */
export function photoShown(file: File, result: DecodedImage): void {
  shownFile = file
  exportDetailsOf(result)
  useHdrStore.getState().setPhoto({ available: result.hdrAvailable, decoded: result.hdr, peak: result.peak })
}

/**
 * Swaps the photo on screen for its HDR or SDR version, whichever the HDR
 * setting and screen now call for; edits, history and view stay.
 */
export async function redecodeForHdr(): Promise<void> {
  const file = shownFile
  const hdr = useHdrStore.getState()
  if (!file || !hasNativeDecoder() || !hdr.available || wantHdr(hdr) === hdr.decoded) return
  const result = await decodeNatively(file, wantHdr(hdr))
  if (file !== shownFile) return // another photo opened meanwhile
  exportDetailsOf(result)
  useHdrStore.getState().setPhoto({ available: result.hdrAvailable, decoded: result.hdr, peak: result.peak })
  useEditorStore.getState().swapImage(result.data, result.width, result.height)
}
