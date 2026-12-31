import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { EditorState, GlobalAdjustments, HistoryEntry, AdjustmentTab, ImagePixels } from './types'
import { DEFAULT_ADJUSTMENTS } from './types'
import type { Mask, MaskShape, MaskAdjustments } from '../masks/types'
import { DEFAULT_MASK_ADJUSTMENTS } from '../masks/types'
import type { RecentFile } from '../utils/recent-files'

interface EditorActions {
  // Image
  setImage: (data: ImagePixels, width: number, height: number, fileName: string, fileSize: number) => void
  restoreImage: (data: ImagePixels, width: number, height: number, recent: RecentFile) => void
  // Same photo, new pixels (its HDR or SDR version): edits, history and view stay.
  swapImage: (data: ImagePixels, width: number, height: number) => void
  /** Back to no photo open. */
  closeImage: () => void

  // Adjustments
  setAdjustment: <K extends keyof GlobalAdjustments>(key: K, value: GlobalAdjustments[K]) => void
  resetAdjustments: () => void
  applyLook: (look: Pick<EditorState, 'adjustments' | 'masks'>) => void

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
  setView: (zoom: number, panX: number, panY: number) => void
  toggleHistogram: () => void
  setLoading: (loading: boolean) => void

  // History
  undo: () => void
  redo: () => void
}

export type EditorStore = EditorState & EditorActions

// Undo goes back one step at a time. A step is every change to the edits since
// startUndoStep was last called: each press and key does that (Editor.tsx), so
// a slider's whole drag is one step, and so do the single changes below, like
// adding a look or rotating.
const MAX_STEPS = 50
let inStep = false
export function startUndoStep(): void { inStep = false }

export const useEditorStore = create<EditorStore>()(
  persist(
    (set, get) => {
  const edits = (): HistoryEntry => {
    const { adjustments, masks, rotation } = get()
    return { adjustments, masks, rotation }
  }

  // Every change to the edits goes through here. A step's first change
  // records what the edits were before it.
  const edit = (change: Partial<EditorState>) => {
    if (inStep) { set(change); return }
    inStep = true
    set({ ...change, past: [...get().past, edits()].slice(-MAX_STEPS), future: [] })
  }

  // For what's one step by itself, however it was started.
  const editStep = (change: Partial<EditorState>) => {
    startUndoStep()
    edit(change)
    startUndoStep()
  }

  // Turning the photo keeps the part in the middle of the view there.
  const turnTo = (rotation: number): Partial<EditorState> => {
    let { panX, panY } = get()
    const turns = (rotation - get().rotation + 360) % 360 / 90
    for (let i = 0; i < turns; i++) [panX, panY] = [-panY, panX]
    return { rotation, panX, panY }
  }

  const goTo = (entry: HistoryEntry, past: HistoryEntry[], future: HistoryEntry[]) => {
    startUndoStep()
    const { activeMaskId } = get()
    set({
      ...entry, ...turnTo(entry.rotation), past, future,
      activeMaskId: entry.masks.some((m) => m.id === activeMaskId) ? activeMaskId : null,
    })
  }

  return {
  // Initial state
  originalImage: null,
  imageWidth: 0,
  imageHeight: 0,
  fileName: null,
  fileSize: null,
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
  past: [],
  future: [],

  // Actions
  setImage: (data, width, height, fileName, fileSize) => {
    const state = get()
    startUndoStep()
    // Restore: same file re-opened after a reload (image was null, fileName already saved)
    const isRestore = fileName === state.fileName && fileSize === state.fileSize && state.originalImage === null
    if (isRestore) {
      set({ originalImage: data, imageWidth: width, imageHeight: height })
    } else {
      set({
        originalImage: data,
        imageWidth: width,
        imageHeight: height,
        fileName,
        fileSize,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        masks: [],
        activeMaskId: null,
        past: [],
        future: [],
        rotation: 0,
        zoom: 1,
        panX: 0,
        panY: 0,
      })
    }
  },

  restoreImage: (data, width, height, recent) => {
    startUndoStep()
    // Merge defaults in so older saves without HSL/color-grading fields
    // still load cleanly with the expanded adjustment stack.
    set({
      originalImage: data,
      imageWidth: width,
      imageHeight: height,
      fileName: recent.fileName,
      fileSize: recent.fileSize ?? null,
      adjustments: { ...DEFAULT_ADJUSTMENTS, ...recent.adjustments },
      masks: recent.masks.map((m) => ({
        ...m,
        enabled: m.enabled ?? true,
        shape: { ...m.shape },
        adjustments: { ...DEFAULT_MASK_ADJUSTMENTS, ...m.adjustments },
      })),
      activeMaskId: null,
      rotation: recent.rotation,
      past: [],
      future: [],
      zoom: 1,
      panX: 0,
      panY: 0,
    })
  },

  closeImage: () => {
    startUndoStep()
    set({
      originalImage: null, imageWidth: 0, imageHeight: 0, fileName: null, fileSize: null,
      adjustments: { ...DEFAULT_ADJUSTMENTS }, masks: [], activeMaskId: null, rotation: 0,
      past: [], future: [], zoom: 1, panX: 0, panY: 0,
    })
  },

  swapImage: (data, width, height) => {
    set({ originalImage: data, imageWidth: width, imageHeight: height })
  },

  setAdjustment: (key, value) => {
    if (get().adjustments[key] === value) return // nothing to undo
    edit({ adjustments: { ...get().adjustments, [key]: value } })
  },

  resetAdjustments: () => editStep({ adjustments: { ...DEFAULT_ADJUSTMENTS } }),

  applyLook: (look) => editStep({ ...look, activeMaskId: null }),

  addMask: (shape) => {
    const id = `mask_${Date.now()}`
    const mask: Mask = {
      id,
      shape,
      inverted: false,
      enabled: true,
      adjustments: { ...DEFAULT_MASK_ADJUSTMENTS },
    }
    editStep({
      masks: [...get().masks, mask],
      activeMaskId: id,
      activeTab: 'masks',
    })
  },

  removeMask: (id) => {
    const state = get()
    editStep({
      masks: state.masks.filter((m) => m.id !== id),
      activeMaskId: state.activeMaskId === id ? null : state.activeMaskId,
    })
  },

  setActiveMask: (id) => set({ activeMaskId: id }),

  updateMaskShape: (id, shapeUpdate) => {
    edit({
      masks: get().masks.map((m) =>
        m.id === id ? { ...m, shape: { ...m.shape, ...shapeUpdate } } : m,
      ),
    })
  },

  toggleMaskInvert: (id) => {
    editStep({
      masks: get().masks.map((m) =>
        m.id === id ? { ...m, inverted: !m.inverted } : m,
      ),
    })
  },

  toggleMaskEnabled: (id) => {
    editStep({
      masks: get().masks.map((m) =>
        m.id === id ? { ...m, enabled: !m.enabled } : m,
      ),
    })
  },

  duplicateMask: (id) => {
    const state = get()
    const source = state.masks.find((m) => m.id === id)
    if (!source) return
    const newId = `mask_${Date.now()}`
    const copy: Mask = {
      ...source,
      id: newId,
      shape: { ...source.shape, x: source.shape.x + 0.05, y: source.shape.y + 0.05 },
      adjustments: { ...source.adjustments },
    }
    editStep({
      masks: [...state.masks, copy],
      activeMaskId: newId,
    })
  },

  clearAllMasks: () => {
    if (get().masks.length === 0) return
    editStep({ masks: [], activeMaskId: null })
  },

  updateMaskAdjustment: (id, key, value) => {
    if (get().masks.find((m) => m.id === id)?.adjustments[key] === value) return
    edit({
      masks: get().masks.map((m) =>
        m.id === id
          ? { ...m, adjustments: { ...m.adjustments, [key]: value } }
          : m,
      ),
    })
  },

  rotateImage: () => editStep(turnTo((get().rotation + 90) % 360)),

  setActiveTab: (tab) => set({ activeTab: tab }),
  setShowBeforeAfter: (show) => set({ showBeforeAfter: show }),
  setView: (zoom, panX, panY) => set({ zoom, panX, panY }),
  toggleHistogram: () => set((s) => ({ showHistogram: !s.showHistogram })),
  setLoading: (loading) => set({ isLoading: loading }),

  undo: () => {
    const { past, future } = get()
    if (past.length) goTo(past[past.length - 1], past.slice(0, -1), [...future, edits()])
  },

  redo: () => {
    const { past, future } = get()
    if (future.length) goTo(future[future.length - 1], [...past, edits()], future.slice(0, -1))
  },
  }
    },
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
        fileSize: state.fileSize,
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
