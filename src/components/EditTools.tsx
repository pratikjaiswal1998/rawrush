import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEditorStore } from '../state/editor-store'
import { SettingsMenu, type SettingsMenuState } from './SettingsMenu'

const icon = (paths: React.ReactNode, style?: React.CSSProperties) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={style}>
    {paths}
  </svg>
)
const undoArrow = <><path d="M3 7v6h6" /><path d="M3 13a9 9 0 1 0 3-7.7L3 7" /></>

/** Undo and Redo. */
export function HistoryButtons() {
  const undo = useEditorStore((s) => s.undo)
  const redo = useEditorStore((s) => s.redo)
  const canUndo = useEditorStore((s) => s.past.length > 0)
  const canRedo = useEditorStore((s) => s.future.length > 0)
  return (
    <>
      <button className="toolbar-btn" onClick={undo} disabled={!canUndo} title="Undo (Z)" aria-label="Undo">
        {icon(undoArrow)}
      </button>
      <button className="toolbar-btn" onClick={redo} disabled={!canRedo} title="Redo (X)" aria-label="Redo">
        {icon(undoArrow, { transform: 'scaleX(-1)' })}
      </button>
    </>
  )
}

/**
 * Rotate, the histogram and, where there's no right-click, a button for the
 * photo's settings menu (copy, paste, presets, reset).
 */
export function PhotoButtons() {
  const rotateImage = useEditorStore((s) => s.rotateImage)
  const toggleHistogram = useEditorStore((s) => s.toggleHistogram)
  const hasPhoto = useEditorStore((s) => s.originalImage !== null)
  const [menu, setMenu] = useState<SettingsMenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  return (
    <>
      <button className="toolbar-btn" onClick={rotateImage} title="Rotate 90°" aria-label="Rotate 90°">
        {icon(<><path d="M21 2v6h-6" /><path d="M21 8A9 9 0 0 0 6.67 5.27L3 9" /><path d="M3 22v-6h6" /><path d="M3 16a9 9 0 0 0 14.33 2.73L21 15" /></>)}
      </button>
      <button className="toolbar-btn" onClick={toggleHistogram} title="Toggle histogram" aria-label="Histogram">
        {icon(<><rect x="3" y="12" width="4" height="8" /><rect x="10" y="6" width="4" height="14" /><rect x="17" y="2" width="4" height="18" /></>)}
      </button>
      <button
        className="toolbar-btn toolbar-more"
        onClick={(e) => {
          const button = e.currentTarget.getBoundingClientRect()
          setMenu({ x: button.right, y: button.bottom, target: { kind: 'photo' } })
        }}
        disabled={!hasPhoto}
        aria-haspopup="menu"
        aria-label="Settings and presets"
      >
        {icon(<><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>)}
      </button>
      {menu && createPortal(<SettingsMenu menu={menu} onClose={closeMenu} />, document.body)}
    </>
  )
}
