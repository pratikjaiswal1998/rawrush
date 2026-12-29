import { useEffect, useRef, useState, useCallback } from 'react'
import { useEditorStore } from '../state/editor-store'
import { triggerFileInput } from '../utils/file-io'
import { photoAcceptString } from '../utils/photo-formats'
import { canPickNatively, pickNatively } from '../utils/native-pick'
import { askRename } from '../state/rename-store'
import {
  canRename,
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
import { canLike, loadLikes, useLikesStore } from '../state/likes-store'
import { arrowKeyList, sorted, useSortStore } from '../state/sort-store'
import { LikedList } from './Likes'
import { SortSelect } from './SortSelect'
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
  const [tab, setTab] = useState<'recent' | 'liked'>('recent')
  const order = useSortStore((s) => s.recent)
  const likedCount = useLikesStore((s) => s.photos.length)
  const restoreImage = useEditorStore((s) => s.restoreImage)
  const setLoading = useEditorStore((s) => s.setLoading)
  const setActiveTab = useEditorStore((s) => s.setActiveTab)

  const [open, setOpen] = useState(false)
  // Removed ones stay in the list, with an Undo, until it closes.
  const [files, setFiles] = useState<(RecentFile & { removed?: boolean })[]>([])
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  // Right-click on a photo in the list: copy its settings, or paste into it.
  const [menu, setMenu] = useState<SettingsMenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const refresh = useCallback(async () => {
    setFiles(await getRecentFiles())
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
    if (canLike()) void loadLikes().catch(() => {})
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    const handler = (e: PointerEvent) => {
      const t = e.target as Element
      if (wrapRef.current && !wrapRef.current.contains(t) && !t.closest?.('.ctx-menu, .rename-backdrop')) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', handler)
    return () => document.removeEventListener('pointerdown', handler)
  }, [open])

  const handleReload = async (recent: RecentFile) => {
    if (openSavedPhoto(recent, arrowKeyList(files.filter((f) => !f.removed), order))) { setOpen(false); return }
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
      markEditBaseline()
      await saveRecentFile({ ...recent, openedAt: Date.now() })
      setActiveTab('light')
    } catch (e) {
      alert(`Failed to load: ${e instanceof Error ? e.message : e}`)
    } finally {
      setLoadingId(null)
      setLoading(false)
    }
  }

  const setRemoved = async (recent: RecentFile, removed: boolean) => {
    try {
      if (removed) {
        await deleteRecentFile(recent.fileName, recent.fileSize)
        // If it's the open photo, only another change saves it again.
        const open = useEditorStore.getState()
        if (open.fileName === recent.fileName && (open.fileSize ?? undefined) === recent.fileSize) markEditBaseline()
      } else {
        await saveRecentFile(recent)
      }
      setFiles((list) => list.map((f) =>
        f.fileName === recent.fileName && f.fileSize === recent.fileSize ? { ...f, removed } : f))
    } catch (e) {
      alert(`Couldn’t ${removed ? 'remove' : 'bring back'} ${recent.fileName}: ${e instanceof Error ? e.message : e}`)
    }
  }

  return (
    <div className="recent-dd" ref={wrapRef}>
      <button
        className={`toolbar-btn${open ? ' toolbar-btn--active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={canLike() ? 'Recent and liked photos' : 'Recent files'}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />
        </svg>
        <span className="toolbar-label">Recent</span>
      </button>

      {open && (
        <div className="recent-dd-menu">
          {canLike() && (
            <div className="toolbar-mode recent-dd-tabs" role="group" aria-label="Show">
              <button className={`toolbar-mode-btn${tab === 'recent' ? ' toolbar-mode-btn--on' : ''}`}
                onClick={() => setTab('recent')} aria-pressed={tab === 'recent'}>Recent</button>
              <button className={`toolbar-mode-btn${tab === 'liked' ? ' toolbar-mode-btn--on' : ''}`}
                onClick={() => setTab('liked')} aria-pressed={tab === 'liked'}>Liked{likedCount > 0 && ` ${likedCount}`}</button>
            </div>
          )}
          {tab === 'liked' ? <LikedList onClose={() => setOpen(false)} /> : files.length === 0 ? (
            <div className="recent-dd-empty">No recent files</div>
          ) : (
            <>
            <SortSelect list="recent" photos={files} />
            {sorted(files, order, (f) => f.openedAt).map(({ removed, ...f }) => removed ? (
              <div key={`${f.fileName} [${f.fileSize}]`} className="recent-dd-item recent-dd-item--removed">
                <div className="recent-dd-load">
                  <span className="recent-dd-name">{f.fileName}</span>
                  <span className="recent-dd-time">Removed with its edits</span>
                </div>
                <button className="undo-btn" onClick={() => void setRemoved(f, false)}>Undo</button>
              </div>
            ) : (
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
                {canRename() && f.path && (
                  <button className="recent-dd-del recent-dd-rename" onClick={() => askRename(f, () => void refresh())}
                    title="Rename this photo" aria-label={`Rename ${f.fileName}`}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
                      <path d="M4 20h4L19 9l-4-4L4 16z" />
                    </svg>
                  </button>
                )}
                <button
                  className="recent-dd-del"
                  onClick={() => void setRemoved(f, true)}
                  title="Remove from Recent, with its edits"
                  aria-label={`Remove ${f.fileName} and its edits`}
                >
                  ×
                </button>
              </div>
            ))}
            </>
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
