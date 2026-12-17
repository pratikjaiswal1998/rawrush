import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { EditorState, GlobalAdjustments, HistoryEntry, AdjustmentTab, ImagePixels } from './types'
import { DEFAULT_ADJUSTMENTS } from './types'
import type { Mask, MaskShape, MaskAdjustments } from '../masks/types'
import { DEFAULT_MASK_ADJUSTMENTS } from '../masks/types'
import type { RecentFile } from '../utils/recent-files'

interface EditorActions {
  // Image
  setImage: (data: ImagePixels, width: number, height: number, fileName: string) => void
  restoreImage: (data: ImagePixels, width: number, height: number, recent: RecentFile) => void
  // Same photo, new pixels (its HDR or SDR version): edits, history and view stay.
  swapImage: (data: ImagePixels, width: number, height: number) => void

  // Adjustments
  setAdjustment: <K extends keyof GlobalAdjustments>(key: K, value: GlobalAdjustments[K]) => void
  resetAdjustments: () => void

  // Masks
  addMask: (shape: MaskShape) => void
  removeMask: (id: string) => void
  setActiveMask: (id: string | null) => void
  updateMaskShape: (id: string, shape: Partial<MaskShape>) => void
  toggleMaskInvert: (id: string) => void
  toggleMaskEnabled: (id: string) => void
  duplicateMask: (id: string) => void
  clearAllMasks: () => void
  updateMaskAdjustment: <K extends keyof MaskAdjustments>(id: string, key: K, value: MaskAdjustments[K]) => void

  // Transform
  rotateImage: () => void

  // UI
  setActiveTab: (tab: AdjustmentTab) => void
  setShowBeforeAfter: (show: boolean) => void
  setZoom: (zoom: number) => void
  setPan: (x: number, y: number) => void
  toggleHistogram: () => void
  setLoading: (loading: boolean) => void

  // History
  pushHistory: () => void
  undo: () => void
  redo: () => void
}

export type EditorStore = EditorState & EditorActions

export const useEditorStore = create<EditorStore>()(
  persist(
    (set, get) => ({
  // Initial state
  originalImage: null,
  imageWidth: 0,
  imageHeight: 0,
  fileName: null,
  adjustments: { ...DEFAULT_ADJUSTMENTS },
  masks: [],
  activeMaskId: null,
  rotation: 0,
  activeTab: 'light',
  showBeforeAfter: false,
  zoom: 1,
  panX: 0,
  panY: 0,
  showHistogram: false,
  isLoading: false,
  historyIndex: -1,
  history: [],

  // Actions
  setImage: (data, width, height, fileName) => {
    const state = get()
    // Restore: same file re-opened after a reload (image was null, fileName already saved)
    const isRestore = fileName === state.fileName && state.originalImage === null
    if (isRestore) {
      set({ originalImage: data, imageWidth: width, imageHeight: height })
    } else {
      set({
        originalImage: data,
        imageWidth: width,
        imageHeight: height,
        fileName,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        masks: [],
        activeMaskId: null,
        history: [],
        historyIndex: -1,
        rotation: 0,
        zoom: 1,
        panX: 0,
        panY: 0,
      })
    }
  },

  restoreImage: (data, width, height, recent) => {
    // Merge defaults in so older saves without HSL/color-grading fields
    // still load cleanly with the expanded adjustment stack.
    set({
      originalImage: data,
      imageWidth: width,
      imageHeight: height,
      fileName: recent.fileName,
      adjustments: { ...DEFAULT_ADJUSTMENTS, ...recent.adjustments },
      masks: recent.masks.map((m) => ({
        ...m,
        enabled: m.enabled ?? true,
        shape: { ...m.shape },
        adjustments: { ...DEFAULT_MASK_ADJUSTMENTS, ...m.adjustments },
      })),
      activeMaskId: null,
      rotation: recent.rotation,
      history: [],
      historyIndex: -1,
      zoom: 1,
      panX: 0,
      panY: 0,
    })
  },

  swapImage: (data, width, height) => {
    set({ originalImage: data, imageWidth: width, imageHeight: height })
  },

  setAdjustment: (key, value) => {
    const state = get()
    set({
      adjustments: { ...state.adjustments, [key]: value },
    })
  },

  resetAdjustments: () => {
    get().pushHistory()
    set({ adjustments: { ...DEFAULT_ADJUSTMENTS } })
  },

  addMask: (shape) => {
    const id = `mask_${Date.now()}`
    const mask: Mask = {
      id,
      shape,
      inverted: false,
      enabled: true,
      adjustments: { ...DEFAULT_MASK_ADJUSTMENTS },
    }
    const state = get()
    state.pushHistory()
    set({
      masks: [...state.masks, mask],
      activeMaskId: id,
      activeTab: 'masks',
    })
  },

  removeMask: (id) => {
    const state = get()
    state.pushHistory()
    set({
      masks: state.masks.filter((m) => m.id !== id),
      activeMaskId: state.activeMaskId === id ? null : state.activeMaskId,
    })
  },

  setActiveMask: (id) => set({ activeMaskId: id }),

  updateMaskShape: (id, shapeUpdate) => {
    const state = get()
    set({
      masks: state.masks.map((m) =>
        m.id === id ? { ...m, shape: { ...m.shape, ...shapeUpdate } } : m,
      ),
    })
  },

  toggleMaskInvert: (id) => {
    const state = get()
    set({
      masks: state.masks.map((m) =>
        m.id === id ? { ...m, inverted: !m.inverted } : m,
      ),
    })
  },

  toggleMaskEnabled: (id) => {
    const state = get()
    set({
      masks: state.masks.map((m) =>
        m.id === id ? { ...m, enabled: !m.enabled } : m,
      ),
    })
  },

  duplicateMask: (id) => {
    const state = get()
    const source = state.masks.find((m) => m.id === id)
    if (!source) return
    state.pushHistory()
    const newId = `mask_${Date.now()}`
    const copy: Mask = {
      ...source,
      id: newId,
      shape: { ...source.shape, x: source.shape.x + 0.05, y: source.shape.y + 0.05 },
      adjustments: { ...source.adjustments },
    }
    set({
      masks: [...state.masks, copy],
      activeMaskId: newId,
    })
  },

  clearAllMasks: () => {
    const state = get()
    if (state.masks.length === 0) return
    state.pushHistory()
    set({ masks: [], activeMaskId: null })
  },

  updateMaskAdjustment: (id, key, value) => {
    const state = get()
    set({
      masks: state.masks.map((m) =>
        m.id === id
          ? { ...m, adjustments: { ...m.adjustments, [key]: value } }
          : m,
      ),
    })
  },

  rotateImage: () => {
    const state = get()
    set({ rotation: (state.rotation + 90) % 360 })
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setShowBeforeAfter: (show) => set({ showBeforeAfter: show }),
  setZoom: (zoom) => set({ zoom: Math.max(0.1, Math.min(10, zoom)) }),
  setPan: (x, y) => set({ panX: x, panY: y }),
  toggleHistogram: () => set((s) => ({ showHistogram: !s.showHistogram })),
  setLoading: (loading) => set({ isLoading: loading }),

  pushHistory: () => {
    const state = get()
    const entry: HistoryEntry = {
      adjustments: { ...state.adjustments },
      masks: state.masks.map((m) => ({ ...m, shape: { ...m.shape }, adjustments: { ...m.adjustments } })),
    }
    const newHistory = state.history.slice(0, state.historyIndex + 1)
    newHistory.push(entry)
    // Keep max 50 entries
    if (newHistory.length > 50) newHistory.shift()
    set({ history: newHistory, historyIndex: newHistory.length - 1 })
  },

  undo: () => {
    const state = get()
    if (state.historyIndex < 0) return
    const entry = state.history[state.historyIndex]
    set({
      adjustments: { ...entry.adjustments },
      masks: entry.masks.map((m) => ({ ...m })),
      historyIndex: state.historyIndex - 1,
    })
  },

  redo: () => {
    const state = get()
    if (state.historyIndex >= state.history.length - 1) return
    const entry = state.history[state.historyIndex + 1]
    set({
      adjustments: { ...entry.adjustments },
      masks: entry.masks.map((m) => ({ ...m })),
      historyIndex: state.historyIndex + 1,
    })
  },
    }),
    {
      name: 'raw-editor-session',
      storage: createJSONStorage(() => sessionStorage),
      // Only persist settings — never the image data (privacy: image stays in memory only)
      partialize: (state) => ({
        adjustments: state.adjustments,
        masks: state.masks,
        activeMaskId: state.activeMaskId,
        rotation: state.rotation,
        fileName: state.fileName,
        activeTab: state.activeTab,
        showHistogram: state.showHistogram,
      }),
      // Migrate on rehydrate: older saves may lack HSL/color-grading fields
      // on masks or adjustments. Merge defaults in so the shader always
      // sees a complete uniform set.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<EditorStore>
        const mergedAdjustments = { ...DEFAULT_ADJUSTMENTS, ...(p.adjustments ?? {}) }
        const mergedMasks = (p.masks ?? []).map((m) => ({
          ...m,
          enabled: m.enabled ?? true,
          shape: { ...m.shape },
          adjustments: { ...DEFAULT_MASK_ADJUSTMENTS, ...m.adjustments },
        }))
        return {
          ...current,
          ...p,
          adjustments: mergedAdjustments,
          masks: mergedMasks,
        } as EditorStore
      },
    }
  )
)
