import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEditorStore } from '../state/editor-store'
import { canLike, isLiked, likeKey, setLiked, toggleLike, useLikesStore, type LikedPhoto } from '../state/likes-store'
import { arrowKeyList, sorted, useSortStore } from '../state/sort-store'
import { openSavedPhoto } from '../utils/recent-files'
import { SortSelect } from './SortSelect'
import { cancelSharing, shareLiked, sharePhoto, useShareProgress } from '../utils/share'

// Liking photos: the heart button, the list of liked photos (in Recent's
// menu), Share for one or all of them, and the "Liked only" filter.

const isMacApp = () => !!window.webkit?.messageHandlers?.rawEditorBrowse

const Heart = ({ filled, size = 18 }: { filled: boolean; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z" />
  </svg>
)

/** Likes the open photo, or takes the like back. On a phone it's on the photo
 *  (`onPhoto`), where the thumb is; the toolbar has no room for it. */
export function LikeButton({ onPhoto = false }: { onPhoto?: boolean }) {
  const hasPhoto = useEditorStore((s) => s.originalImage !== null)
  const fileName = useEditorStore((s) => s.fileName)
  const fileSize = useEditorStore((s) => s.fileSize)
  const liked = useLikesStore((s) => isLiked(s.photos, { fileName, fileSize }))
  if (!canLike() || (onPhoto && !hasPhoto)) return null
  return (
    <button
      className={`toolbar-btn like-btn${onPhoto ? ' like-btn--photo' : ''}${liked && hasPhoto ? ' like-btn--on' : ''}`}
      onClick={toggleLike}
      disabled={!hasPhoto}
      aria-pressed={liked}
      aria-label="Like"
      title={liked ? 'Liked. Click to take it back (L)' : 'Like (L): Share can send all liked photos at once'}
    >
      <Heart filled={liked && hasPhoto} size={onPhoto ? 22 : 18} />
    </button>
  )
}

/** Mac app: shown while the arrow keys skip photos that aren't liked. */
export function LikedOnlyPill() {
  const on = useLikesStore((s) => s.onlyLiked)
  const setOnlyLiked = useLikesStore((s) => s.setOnlyLiked)
  if (!on) return null
  return (
    <button className="liked-only" onClick={() => setOnlyLiked(false)} title="The arrow keys show only this folder’s liked photos. Click to show all.">
      <Heart filled size={11} /> Liked only <span aria-hidden>×</span>
    </button>
  )
}

const folderOf = (photo: LikedPhoto) => (isMacApp() ? photo.path?.split('/').at(-2) : undefined)

function shareAll(anchor: DOMRect): void {
  shareLiked(anchor).catch((e) => alert(`Couldn’t share the liked photos: ${e instanceof Error ? e.message : e}`))
}

/** The liked photos from every folder: open one, take likes back, share them all. */
export function LikedList({ onClose }: { onClose: () => void }) {
  const photos = useLikesStore((s) => s.photos)
  const onlyLiked = useLikesStore((s) => s.onlyLiked)
  const setOnlyLiked = useLikesStore((s) => s.setOnlyLiked)
  // Photos whose like is taken back stay in the list until it closes, to like them again.
  const [seen, setSeen] = useState<LikedPhoto[]>([])
  const order = useSortStore((s) => s.liked)
  const listed = sorted([...photos, ...seen.filter((p) => !isLiked(photos, p))], order, (p) => p.likedAt)

  const toggle = (photo: LikedPhoto) => {
    const liked = isLiked(photos, photo)
    if (liked) setSeen((list) => [...list.filter((p) => likeKey(p) !== likeKey(photo)), photo])
    void setLiked(photo, !liked)
  }

  return (
    <>
      {listed.length > 0 && <SortSelect list="liked" photos={listed} />}
      {listed.length === 0 ? (
        <div className="recent-dd-empty">Tap the heart on a photo to collect it here</div>
      ) : (
        <div className="liked-list">
          {listed.map((p) => {
            const liked = isLiked(photos, p)
            return (
              <div key={likeKey(p)} className={`recent-dd-item${liked ? '' : ' liked-item--off'}`}>
                <button className="recent-dd-load" onClick={() => { openSavedPhoto(p, arrowKeyList(listed, order)); onClose() }}>
                  <span className="recent-dd-name" title={p.path ?? p.fileName}>{p.fileName}</span>
                  {folderOf(p) && <span className="recent-dd-time">{folderOf(p)}</span>}
                </button>
                <button
                  className={`recent-dd-del liked-heart${liked ? ' liked-heart--on' : ''}`}
                  onClick={() => toggle(p)}
                  aria-pressed={liked}
                  aria-label={`Like ${p.fileName}`}
                >
                  <Heart filled={liked} size={16} />
                </button>
              </div>
            )
          })}
        </div>
      )}
      {isMacApp() && (
        <label className="liked-filter">
          <input type="checkbox" checked={onlyLiked} onChange={(e) => { setOnlyLiked(e.target.checked); e.target.blur() }} />
          Arrow keys show only liked photos
        </label>
      )}
      {photos.length > 0 && (
        <div className="liked-actions">
          <button className="undo-btn" onClick={() => {
            if (!confirm(`Take back all ${photos.length} likes? The photos and their edits stay.`)) return
            for (const p of photos) void setLiked(p, false)
          }}>Unlike all</button>
          <button className="undo-btn liked-share" onClick={() => {
            const button = document.querySelector('.toolbar-share')?.getBoundingClientRect() ?? new DOMRect()
            onClose()
            shareAll(button)
          }}>{photos.length === 1 ? 'Share 1 photo' : `Share all ${photos.length}`}</button>
        </div>
      )}
    </>
  )
}

/**
 * Share: the open photo, or all liked ones at once. It asks which only when
 * there are liked photos besides the open one.
 */
export function ShareButton() {
  const fileName = useEditorStore((s) => s.fileName)
  const fileSize = useEditorStore((s) => s.fileSize)
  const hasPhoto = useEditorStore((s) => s.originalImage !== null)
  const photos = useLikesStore((s) => s.photos)
  const busy = useShareProgress((s) => s.progress !== null)
  const [sharing, setSharing] = useState(false)
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const others = photos.some((p) => likeKey(p) !== likeKey({ fileName, fileSize }))

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!menuRef.current?.contains(t) && !buttonRef.current?.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const shareOne = (anchor: DOMRect) => {
    setSharing(true)
    sharePhoto(anchor)
      .catch((e) => alert(`Couldn’t share the photo: ${e instanceof Error ? e.message : e}`))
      .finally(() => setSharing(false))
  }

  return (
    <>
      <button
        ref={buttonRef}
        className="toolbar-btn toolbar-share"
        onClick={(e) => {
          const anchor = e.currentTarget.getBoundingClientRect()
          if (others) setMenu(menu ? null : anchor)
          else shareOne(anchor)
        }}
        disabled={(!hasPhoto && !others) || sharing || busy}
        aria-busy={sharing}
        aria-haspopup={others ? 'menu' : undefined}
        aria-label="Share"
        title={sharing ? 'Preparing the photo…' : 'Share: AirDrop, Messages, Mail and more'}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M8 10H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-2" />
        </svg>
      </button>
      {menu && createPortal(
        <div ref={menuRef} className="ctx-menu share-menu" role="menu" style={{ top: menu.bottom + 4, right: Math.max(4, window.innerWidth - menu.right) }}>
          <button className="ctx-item" role="menuitem" disabled={!hasPhoto} onClick={() => { setMenu(null); shareOne(menu) }}>
            Share This Photo
          </button>
          <button className="ctx-item" role="menuitem" onClick={() => { setMenu(null); shareAll(menu) }}>
            <span>{photos.length === 1 ? 'Share the Liked Photo' : `Share ${photos.length} Liked Photos`}</span>
            <Heart filled size={14} />
          </button>
        </div>,
        document.body,
      )}
    </>
  )
}

/** Covers the editor while the liked photos are prepared. */
export function ShareProgress() {
  const progress = useShareProgress((s) => s.progress)
  const cancelled = useShareProgress((s) => s.cancelled)
  if (!progress) return null
  return (
    <div className="loading-overlay" role="status">
      <div className="loading-spinner" />
      <span>{cancelled ? 'Stopping…' : `Preparing ${Math.min(progress.done + 1, progress.total)} of ${progress.total} liked photos…`}</span>
      <button className="ctx-btn" onClick={cancelSharing} disabled={cancelled}>Cancel</button>
    </div>
  )
}
