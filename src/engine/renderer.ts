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

export interface HistogramData { r: Uint32Array; g: Uint32Array; b: Uint32Array }

/** Linear extended-sRGB RGBA half floats, rows top to bottom (HDR export). */
export interface HdrRender { data: Uint16Array; width: number; height: number }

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
  ): void
  /** Full-size SDR render (HDR photos fitted into SDR) on a 2D-encodable canvas. */
  renderFullRes(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number,
    hdr?: HdrOptions,
  ): Promise<HTMLCanvasElement>
  /** Full-size linear HDR render for an HDR (gain map) export. WebGPU only. */
  renderFullResHdr?(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number,
  ): Promise<HdrRender>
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
