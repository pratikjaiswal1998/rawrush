import type { GlobalAdjustments, ImagePixels } from '../state/types'
import type { MaskAdjustments } from '../masks/types'

/** How a frame treats brightness above SDR white (1.0). */
export interface HdrOptions {
  /** The pixels are a photo's HDR version: keep values above 1.0 through every adjustment. */
  hdr: boolean
  /** Show HDR on an extended-range canvas, highlights fitted into `headroom`. */
  display: boolean
  /** The most the screen can show, as a multiple of SDR white (1 = SDR). */
  headroom: number
}

export const SDR: HdrOptions = { hdr: false, display: false, headroom: 1 }

/**
 * Counts per bin for R, G and B. SDR: 256 bins, 0 to SDR white (encoded,
 * like the picture). HDR (`hdrStops` > 0): the same 256 SDR bins, then
 * HDR_BINS_PER_STOP bins for each stop above SDR white, up to `hdrStops`.
 */
export interface HistogramData { r: Uint32Array; g: Uint32Array; b: Uint32Array; hdrStops?: number }

/** Width of one stop above SDR white in an HDR histogram, in bins. */
export const HDR_BINS_PER_STOP = 64
/** The most stops above SDR white an HDR histogram shows (16× white). */
const MAX_HDR_STOPS = 4

/** Linear Display P3 RGBA half floats, HDR above 1, rows top to bottom. */
export interface HdrRender { data: Uint16Array; width: number; height: number }

/** What comes into a layer, small: linear Display P3 RGBA, rows top to bottom. */
export interface LayerInput { data: Float32Array; width: number; height: number }

/** RGBA bytes in `colorSpace`, rows top to bottom. */
export interface SdrRender { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number; colorSpace: PredefinedColorSpace }

/**
 * What Canvas, the histogram and the export panel need from a renderer:
 * WebGPU (gpu-pipeline.ts, can show HDR) or WebGL 2 (pipeline.ts, SDR only),
 * which is the fallback where WebGPU isn't available.
 */
export interface Renderer {
  readonly kind: 'webgpu' | 'webgl'
  /** Can show HDR on screen (WebGPU canvas with extended tone mapping). */
  readonly hdrDisplay: boolean
  uploadImage(data: ImagePixels, width: number, height: number): void
  updateMaskLayers(layers: Uint8Array[]): void
  render(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    canvasWidth: number,
    canvasHeight: number,
    showOriginal: boolean,
    rotation: number,
    hdr?: HdrOptions,
    /** Show what this layer's qualifier selects: -1 the photo's, else a Local Look's. */
    keyLayer?: number | null,
  ): void
  /** Full-size SDR render (HDR photos fitted into SDR). */
  renderFullRes(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number,
    hdr?: HdrOptions,
  ): Promise<SdrRender>
  /** Full-size linear HDR render for an HDR (gain map) export, or with its
   *  highlights fitted into `headroom` for an HDR video. WebGPU only. */
  renderFullResHdr?(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number,
    headroom?: number,
  ): Promise<HdrRender>
  /** The colors a layer starts from, for picking one: -1 the photo's own, else
   *  a Local Look's. WebGL draws over the canvas for it: render again after. */
  readLayerInput(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    layer: number,
    rotation: number,
    hdr: boolean,
  ): Promise<LayerInput>
  /** Histogram of the last frame drawn, as shown in SDR. */
  readHistogramData(): Promise<HistogramData>
  /** Small JPEG data URL of the last frame drawn (export panel preview). */
  previewDataUrl(maxSize: number): Promise<string | null>
  getImageDimensions(): { width: number; height: number }
  destroy(): void
}

/** Bins sampled RGBA8 pixels: at most ~256k samples, point-sampled. */
export function histogramOf(pixels: Uint8Array | Uint8ClampedArray, pixelCount: number): HistogramData {
  const r = new Uint32Array(256)
  const g = new Uint32Array(256)
  const b = new Uint32Array(256)
  const step = Math.max(1, Math.floor(pixelCount / (512 * 512))) * 4
  for (let i = 0; i < pixelCount * 4; i += step) {
    r[pixels[i]]++
    g[pixels[i + 1]]++
    b[pixels[i + 2]]++
  }
  return { r, g, b }
}

let halfToFloat: Float32Array | null = null
/** Every half float's value, by its bits (built once, 256 KB). */
export function halfLut(): Float32Array {
  if (halfToFloat) return halfToFloat
  const lut = new Float32Array(65536)
  for (let h = 0; h < 65536; h++) {
    const sign = h & 0x8000 ? -1 : 1
    const exp = (h >> 10) & 0x1f
    const frac = h & 0x3ff
    lut[h] = exp === 0 ? sign * 2 ** -14 * (frac / 1024)
      : exp === 31 ? (frac ? NaN : sign * Infinity)
        : sign * 2 ** (exp - 15) * (1 + frac / 1024)
  }
  return (halfToFloat = lut)
}

/** Encoding of a linear value in [0, 1], the same in sRGB and Display P3. */
const encode = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)

/**
 * Bins sampled linear RGBA half floats (an HDR render, nothing clamped): up
 * to SDR white like histogramOf, then by stops above it, as many as the
 * brightest sample reaches (1 to 4).
 */
export function histogramOfHdr(pixels: Uint16Array, pixelCount: number): HistogramData {
  const lut = halfLut()
  const step = Math.max(1, Math.floor(pixelCount / (512 * 512))) * 4
  let peak = 1
  for (let i = 0; i < pixelCount * 4; i += step) {
    const m = Math.max(lut[pixels[i]], lut[pixels[i + 1]], lut[pixels[i + 2]])
    if (m > peak) peak = m
  }
  const hdrStops = Math.min(MAX_HDR_STOPS, Math.max(1, Math.ceil(Math.log2(peak) - 1e-3)))
  const bins = 256 + hdrStops * HDR_BINS_PER_STOP
  const r = new Uint32Array(bins)
  const g = new Uint32Array(bins)
  const b = new Uint32Array(bins)
  const bin = (v: number) => {
    if (!(v > 0)) return 0
    if (v <= 1) return Math.round(encode(v) * 255)
    return Math.min(bins - 1, 255 + Math.ceil(Math.log2(v) * HDR_BINS_PER_STOP))
  }
  for (let i = 0; i < pixelCount * 4; i += step) {
    r[bin(lut[pixels[i]])]++
    g[bin(lut[pixels[i + 1]])]++
    b[bin(lut[pixels[i + 2]])]++
  }
  return { r, g, b, hdrStops }
}
