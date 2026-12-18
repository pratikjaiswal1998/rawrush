import { useEffect, useRef, useState, useCallback } from 'react'
import { useEditorStore } from '../state/editor-store'
import { triggerFileInput } from '../utils/file-io'
import { photoAcceptString } from '../utils/photo-formats'
import { canPickNatively, pickNatively } from '../utils/native-pick'
import {
  getRecentFiles,
  saveRecentFile,
  deleteRecentFile,
  getFileFromHandle,
  openSavedPhoto,
  type RecentFile,
} from '../utils/recent-files'
import { markEditBaseline } from '../utils/recent-edits'
import { decodePhoto, photoShown } from '../raw/decode-photo'
import { createPortal } from 'react-dom'
import { SettingsMenu, type SettingsMenuState } from './SettingsMenu'

function relativeTime(ts: number): string {
  const mins = Math.floor((Date.now() - ts) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'yesterday'
  return `${days}d ago`
}

export function RecentDropdown() {
  const restoreImage = useEditorStore((s) => s.restoreImage)
  const setLoading = useEditorStore((s) => s.setLoading)
  const setActiveTab = useEditorStore((s) => s.setActiveTab)

  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState<RecentFile[]>([])
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  // Right-click on a photo in the list: copy its settings, or paste into it.
  const [menu, setMenu] = useState<SettingsMenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const refresh = useCallback(async () => {
    setFiles(await getRecentFiles())
  }, [])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      const t = e.target as Element
      if (wrapRef.current && !wrapRef.current.contains(t) && !t.closest?.('.ctx-menu')) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  const handleReload = async (recent: RecentFile) => {
    if (openSavedPhoto(recent)) { setOpen(false); return }
    // iPhone: the photo's copy is gone (or was never kept): pick it again;
    // its saved edits come back on open.
    if (canPickNatively()) { setOpen(false); pickNatively(); return }
    setLoadingId(recent.fileName)
    setLoading(true)
    setOpen(false)
    try {
      let file: File | null = null
      if (recent.handle) file = await getFileFromHandle(recent.handle)
      if (!file) {
        file = await triggerFileInput(photoAcceptString())
        if (!file) return
      }
      const result = await decodePhoto(file)
      photoShown(file, result)
      restoreImage(result.data, result.width, result.height, recent)
      markEditBaseline(recent.fileSize)
      await saveRecentFile({ ...recent, openedAt: Date.now() })
      setActiveTab('light')
    } catch (e) {
      alert(`Failed to load: ${e instanceof Error ? e.message : e}`)
    } finally {
      setLoadingId(null)
      setLoading(false)
    }
  }

  const handleDelete = async (recent: RecentFile, e: React.MouseEvent) => {
    e.stopPropagation()
    await deleteRecentFile(recent.fileName, recent.fileSize)
    void refresh()
  }

  return (
    <div className="recent-dd" ref={wrapRef}>
      <button
        className={`toolbar-btn${open ? ' toolbar-btn--active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Recent files"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />
        </svg>
        <span className="toolbar-label">Recent</span>
      </button>

      {open && (
        <div className="recent-dd-menu">
          {files.length === 0 ? (
            <div className="recent-dd-empty">No recent files</div>
          ) : (
            files.map((f) => (
              <div key={`${f.fileName} [${f.fileSize}]`} className="recent-dd-item"
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu({ x: e.clientX, y: e.clientY, target: { kind: 'recent', entry: f } })
                }}>
                <button
                  className="recent-dd-load"
                  onClick={() => void handleReload(f)}
                  disabled={loadingId === f.fileName}
                >
                  <span className="recent-dd-name" title={f.fileName}>{f.fileName}</span>
                  <span className="recent-dd-time">{relativeTime(f.openedAt)}</span>
                </button>
                <button
                  className="recent-dd-del"
                  onClick={(e) => void handleDelete(f, e)}
                  title="Remove from recent"
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>
      )}
      {menu && createPortal(
        <SettingsMenu menu={menu} onClose={closeMenu} onChanged={() => void refresh()} />,
        document.body,
      )}
    </div>
  )
}
