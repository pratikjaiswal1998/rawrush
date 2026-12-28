import { useEditorStore } from '../state/editor-store'
import { canDelete, deletePhoto, useDeleting } from '../utils/delete-photo'

/** Mac app: deletes the open photo, from RawRush only or to the Trash (the app asks). */
export function DeleteButton() {
  const hasPhoto = useEditorStore((s) => s.originalImage !== null && s.fileName !== null)
  const busy = useDeleting((s) => s.busy)
  if (!canDelete()) return null
  return (
    <button
      className="toolbar-btn delete-btn"
      onClick={() => void deletePhoto()}
      disabled={!hasPhoto || busy}
      aria-label="Delete"
      title="Delete (D): from RawRush only, or to the Trash"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6M10 11v6M14 11v6" />
      </svg>
    </button>
  )
}
