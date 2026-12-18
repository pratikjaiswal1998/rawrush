import { create } from 'zustand'

/**
 * `viewer`: the photo fills the window, like a photo viewer, with only HDR,
 * the View/Edit switch and Share in the toolbar. `editor`: the editing
 * panels and tools. Photos opened from Finder (or the Dock) start in the
 * viewer; the View/Edit switch flips between the two, and every other way
 * of opening or browsing keeps the mode you're in.
 */
export type Mode = 'viewer' | 'editor'

interface ModeState {
  mode: Mode
  setMode: (mode: Mode) => void
}

export const useModeStore = create<ModeState>((set) => ({
  // The Mac app says when it was launched to open photos from Finder.
  mode: window.__rawRushApp?.startInViewer ? 'viewer' : 'editor',
  setMode: (mode) => set({ mode }),
}))
