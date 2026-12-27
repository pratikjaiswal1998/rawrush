import type { Mask } from '../masks/types'

/** One color selected in the photo, with soft edges, and what's changed about it. */
export interface Qualifier {
  // What's selected, measured on what comes into the layer: moving its other
  // sliders doesn't change the selection.
  hue: number        // middle of the hues, 0 to 360
  hueWidth: number   // degrees, 360 = all, grays too
  satMin: number     // 0 to 100, as are the next three
  satMax: number
  lumMin: number
  lumMax: number
  softness: number   // 0 to 100
  // What's changed
  hueShift: number   // -180 to 180
  satShift: number   // -100 to 100
  lumShift: number   // -100 to 100
}

export interface GlobalAdjustments {
  // Light
  exposure: number     // -5 to 5
  contrast: number     // -100 to 100
  highlights: number   // -100 to 100
  shadows: number      // -100 to 100
  whites: number       // -100 to 100
  blacks: number       // -100 to 100

  // Color
  temperature: number  // -100 to 100 (maps to kelvin shift)
  tint: number         // -100 to 100
  vibrance: number     // -100 to 100
  saturation: number   // -100 to 100

  // HSL (per channel: R, O, Y, G, A, B, P, M)
  hslHue: number[]        // 8 channels, -180 to 180
  hslSaturation: number[] // 8 channels, -100 to 100
  hslLuminance: number[]  // 8 channels, -100 to 100
  qualifier: Qualifier | null

  // Color Grading (split toning)
  shadowsHue: number       // 0 to 360
  shadowsSat: number       // 0 to 100
  midtonesHue: number      // 0 to 360
  midtonesSat: number      // 0 to 100
  highlightsHue: number    // 0 to 360
  highlightsSat: number    // 0 to 100

  // Detail
  sharpness: number    // 0 to 100
}

export const DEFAULT_ADJUSTMENTS: GlobalAdjustments = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  hslHue: [0, 0, 0, 0, 0, 0, 0, 0],
  hslSaturation: [0, 0, 0, 0, 0, 0, 0, 0],
  hslLuminance: [0, 0, 0, 0, 0, 0, 0, 0],
  qualifier: null,
  shadowsHue: 220,
  shadowsSat: 0,
  midtonesHue: 0,
  midtonesSat: 0,
  highlightsHue: 40,
  highlightsSat: 0,
  sharpness: 0,
}

export type AdjustmentTab = 'recent' | 'light' | 'color' | 'hsl' | 'grading' | 'masks' | 'export'

// A photo's pixels: linear RGBA, 4 values per pixel, rows top to bottom.
// Float32Array from the page's own decoders; Uint16Array holds half floats
// (from the Mac app's decoder, src/raw/native-decode.ts). 1.0 is SDR white;
// an HDR photo goes above it.
export type ImagePixels = Float32Array | Uint16Array

export interface EditorState {
  // Image data
  originalImage: ImagePixels | null
  imageWidth: number
  imageHeight: number
  fileName: string | null
  fileSize: number | null // in bytes: with the name, tells same-named photos apart

  // Adjustments
  adjustments: GlobalAdjustments
  masks: Mask[]
  activeMaskId: string | null

  // Transform
  rotation: number  // 0, 90, 180, 270

  // UI
  activeTab: AdjustmentTab
  showBeforeAfter: boolean
  zoom: number
  panX: number
  panY: number
  showHistogram: boolean
  isLoading: boolean

  // History: what Undo goes back through, and what Redo brings back (newest last)
  past: HistoryEntry[]
  future: HistoryEntry[]
}

export type HistoryEntry = Pick<EditorState, 'adjustments' | 'masks' | 'rotation'>
