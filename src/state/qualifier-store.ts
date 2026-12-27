import { create } from 'zustand'
import { useEditorStore } from './editor-store'
import { useModeStore } from './mode-store'

/** Whose qualifier: the whole photo's, or a Local Look's (its id). */
export type QualifierLayer = 'photo' | (string & {})

interface QualifierState {
  /** The next press on the photo picks a color for this layer (`add`: one more). */
  picking: { layer: QualifierLayer; add: boolean } | null
  /** The layer whose selection is shown on the photo: left on, or while something is held. */
  showing: QualifierLayer | null
  peeking: QualifierLayer | null
}

/** The qualifier's tools. None of this is saved: the qualifiers themselves are in the adjustments. */
export const useQualifierStore = create<QualifierState>()(() => ({ picking: null, showing: null, peeking: null }))

const clear = () => useQualifierStore.setState({ picking: null, showing: null, peeking: null })

/** Shows the layer's selection until the press ends. */
export function peekSelection(layer: QualifierLayer): void {
  useQualifierStore.setState({ peeking: layer })
  const end = () => {
    useQualifierStore.setState({ peeking: null })
    window.removeEventListener('pointerup', end, true)
    window.removeEventListener('pointercancel', end, true)
  }
  window.addEventListener('pointerup', end, true)
  window.addEventListener('pointercancel', end, true)
}

/** The layer's place among the passes: -1 the photo's own, else its enabled Local Looks. */
export function layerIndex(layer: QualifierLayer | null): number | null {
  if (layer === null) return null
  if (layer === 'photo') return -1
  const i = useEditorStore.getState().masks.filter((m) => m.enabled).findIndex((m) => m.id === layer)
  return i < 0 ? null : i
}

export function layerAdjustments(layer: QualifierLayer) {
  const { adjustments, masks } = useEditorStore.getState()
  return layer === 'photo' ? adjustments : masks.find((m) => m.id === layer)?.adjustments
}

// Another photo, or the viewer: put the tools away.
useEditorStore.subscribe((s, prev) => {
  if (s.fileName !== prev.fileName || s.fileSize !== prev.fileSize) clear()
})
useModeStore.subscribe((s, prev) => { if (s.mode !== prev.mode) clear() })
