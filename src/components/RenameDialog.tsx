import { useState } from 'react'
import { useRenameStore } from '../state/rename-store'
import { renamePhoto } from '../utils/recent-edits'

const close = () => useRenameStore.setState({ photo: null, onRenamed: undefined })

/** Asks for a photo's new name and renames its file (Mac app). */
export function RenameDialog() {
  const photo = useRenameStore((s) => s.photo)
  return photo && <Dialog key={photo.fileName} photo={photo} />
}

function Dialog({ photo }: { photo: NonNullable<ReturnType<typeof useRenameStore.getState>['photo']> }) {
  const dot = photo.fileName.lastIndexOf('.')
  const stem = dot > 0 ? photo.fileName.slice(0, dot) : photo.fileName
  const [name, setName] = useState(stem)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (busy) return
    if (name.trim() === stem) { close(); return }
    setBusy(true)
    try {
      await renamePhoto(photo, name)
      useRenameStore.getState().onRenamed?.()
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  return (
    <div className="rename-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) close() }}>
      <form className="ctx-menu ctx-name rename-box" role="dialog" aria-label="Rename photo"
        onSubmit={(e) => { e.preventDefault(); void save() }}
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); close() } }}>
        <span className="ctx-name-label">Rename photo</span>
        <div className="rename-field">
          <input autoFocus className="ctx-name-input" aria-label="New name" value={name} maxLength={200} spellCheck={false}
            onFocus={(e) => e.target.select()} onChange={(e) => { setName(e.target.value); setError(null) }} />
          <span className="rename-ext">{photo.fileName.slice(stem.length)}</span>
        </div>
        <span className="ctx-sub">This renames the file itself. Its edits and like stay with it.</span>
        {error && <span className="ctx-error">{error}</span>}
        <div className="ctx-name-actions">
          <button type="button" className="ctx-btn" onClick={close} disabled={busy}>Cancel</button>
          <button type="submit" className="ctx-btn ctx-btn--primary" disabled={!name.trim() || busy}>Rename</button>
        </div>
      </form>
    </div>
  )
}
