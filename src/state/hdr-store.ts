import { create } from 'zustand'

/**
 * HDR: what the open photo has, what the window's screen can show, and what
 * the user chose. `auto` (until the HDR button is used) shows HDR whenever
 * the screen can.
 */
export type HdrPref = 'auto' | 'on' | 'off'

const PREF_KEY = 'rawrush-hdr'

interface HdrState {
  pref: HdrPref
  /** How far above SDR white the window's screen can go (1 = SDR only). */
  screenHeadroom: number
  /** The renderer can put HDR on screen (WebGPU, extended range). */
  rendererHdr: boolean
  /** The open photo has an HDR version (RAW, gain map, HDR color space). */
  available: boolean
  /** The open photo's pixels are that HDR version. */
  decoded: boolean
  /** Brightest value in the open photo's pixels (1 = SDR white). */
  peak: number
  setPref: (pref: HdrPref) => void
  setScreenHeadroom: (headroom: number) => void
  setRendererHdr: (can: boolean) => void
  setPhoto: (photo: { available: boolean; decoded: boolean; peak: number }) => void
}

function loadPref(): HdrPref {
  try {
    const v = localStorage.getItem(PREF_KEY)
    if (v === 'on' || v === 'off') return v
  } catch { /* storage unavailable */ }
  return 'auto'
}

function initialHeadroom(): number {
  const native = window.__rawRushScreenInfo?.headroom
  if (typeof native === 'number' && native > 0) return native
  return window.matchMedia?.('(dynamic-range: high)').matches ? 4 : 1
}

export const useHdrStore = create<HdrState>()((set) => ({
  pref: loadPref(),
  screenHeadroom: initialHeadroom(),
  rendererHdr: false,
  available: false,
  decoded: false,
  peak: 1,
  setPref: (pref) => {
    try { localStorage.setItem(PREF_KEY, pref) } catch { /* storage unavailable */ }
    set({ pref })
  },
  setScreenHeadroom: (screenHeadroom) => set({ screenHeadroom }),
  setRendererHdr: (rendererHdr) => set({ rendererHdr }),
  setPhoto: ({ available, decoded, peak }) => set({ available, decoded, peak }),
}))

/** The screen can show anything brighter than SDR white. */
export const screenShowsHdr = (s: Pick<HdrState, 'screenHeadroom'>): boolean => s.screenHeadroom > 1.01

/** Whether photos should open as their HDR version. */
export function wantHdr(s: Pick<HdrState, 'pref' | 'screenHeadroom' | 'rendererHdr'>): boolean {
  if (!s.rendererHdr || s.pref === 'off') return false
  return s.pref === 'on' || screenShowsHdr(s)
}

// The Mac app reports screen changes (window moved to another display, HDR
// turned on or off in System Settings); browsers have the media query.
if (typeof window !== 'undefined') {
  window.addEventListener('rawrush-screen', () => {
    const headroom = window.__rawRushScreenInfo?.headroom
    if (typeof headroom === 'number' && headroom > 0) useHdrStore.getState().setScreenHeadroom(headroom)
  })
  if (!window.__rawRushScreenInfo) {
    window.matchMedia?.('(dynamic-range: high)').addEventListener?.('change', (e) => {
      useHdrStore.getState().setScreenHeadroom(e.matches ? 4 : 1)
    })
  }
}
