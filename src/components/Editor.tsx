import { useEffect, useRef, useState, useCallback } from 'react'
import { startUndoStep, useEditorStore } from '../state/editor-store'
import { useModeStore } from '../state/mode-store'
import { Canvas } from './Canvas'
import { LikeButton, ShareProgress } from './Likes'
import { canLike, loadLikes, toggleLike, useLikesStore } from '../state/likes-store'
import { arrowKeyList, useSortStore } from '../state/sort-store'
import { RenameDialog } from './RenameDialog'
import { useRenameStore } from '../state/rename-store'
import { useShareProgress } from '../utils/share'
import { Toolbar } from './Toolbar'
import { Histogram } from './Histogram'
import { AdjustmentPanel } from './AdjustmentPanel'
import { ColorGradingPanel } from './ColorGradingPanel'
import { MaskPanel } from './MaskPanel'
import { ExportDialog } from './ExportDialog'
import { SidebarSection } from './SidebarSection'
import { HistoryButtons, PhotoButtons } from './EditTools'
import { persistCurrentEdits } from '../utils/recent-edits'
import { canDelete, deletePhoto } from '../utils/delete-photo'
import { copyCurrentSettings, pasteSettings } from '../utils/presets'
import type { AdjustmentTab } from '../state/types'

const BROWSE_STEP: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }

const TABS: { id: AdjustmentTab; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'color', label: 'Color' },
  { id: 'hsl', label: 'HSL' },
  { id: 'grading', label: 'Grading' },
  { id: 'masks', label: 'Looks' },
  { id: 'export', label: 'Export' },
]

// The bottom panel dragged all the way down: just its header and the tabs.
const collapsedHeight = (sheet: HTMLElement) => sheet.querySelector<HTMLElement>('.tab-content')!.offsetTop

/** Keys don't reach the photo behind a dialog. */
const dialogOpen = () => useRenameStore.getState().photo !== null || useShareProgress.getState().progress !== null

export function Editor() {
  const activeTab = useEditorStore((s) => s.activeTab)
  const setActiveTab = useEditorStore((s) => s.setActiveTab)
  const isLoading = useEditorStore((s) => s.isLoading)
  const resetAdjustments = useEditorStore((s) => s.resetAdjustments)
  const undo = useEditorStore((s) => s.undo)
  const redo = useEditorStore((s) => s.redo)
  const viewer = useModeStore((s) => s.mode === 'viewer')

  // For debounced auto-save to recent files
  const adjustments = useEditorStore((s) => s.adjustments)
  const masks = useEditorStore((s) => s.masks)
  const rotation = useEditorStore((s) => s.rotation)
  const fileName = useEditorStore((s) => s.fileName)
  const originalImage = useEditorStore((s) => s.originalImage)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ startY: number; startH: number } | null>(null)
  // null = default CSS. It rests in dvh, not px: px would not fit once the phone is turned.
  const [bottomHeight, setBottomHeight] = useState<number | string | null>(null)

  // Mirror the bottom sheet's height into --sheet-inset so .editor-main can
  // reserve canvas space for it up to a cap (see App.css) — beyond the cap
  // the sheet overlays the image instead of shrinking it.
  useEffect(() => {
    const sheet = bottomRef.current
    const root = editorRef.current
    if (!sheet || !root) return
    const syncInset = () => root.style.setProperty('--sheet-inset', `${sheet.offsetHeight}px`)
    syncInset()
    const observer = new ResizeObserver(syncInset)
    observer.observe(sheet)
    return () => observer.disconnect()
  }, [])

  // Drag handle for mobile bottom panel
  const onDragStart = useCallback((clientY: number) => {
    const el = bottomRef.current
    if (!el) return
    dragRef.current = { startY: clientY, startH: el.offsetHeight }
    el.style.transition = 'none'
  }, [])

  // Use visualViewport where available so mobile URL bar toggling doesn't warp the drag math
  const viewportHeight = () => window.visualViewport?.height ?? window.innerHeight

  const onDragMove = useCallback((clientY: number) => {
    const el = bottomRef.current
    if (!el || !dragRef.current) return
    const delta = dragRef.current.startY - clientY
    const vh = viewportHeight()
    const minH = collapsedHeight(el)
    const maxH = vh * 0.75
    const newH = Math.max(minH, Math.min(maxH, dragRef.current.startH + delta))
    setBottomHeight(newH)
  }, [])

  const onDragEnd = useCallback(() => {
    if (!dragRef.current) return
    dragRef.current = null
    const el = bottomRef.current
    if (!el) return
    el.style.transition = ''
    // Snap to nearest: collapsed, mid, expanded
    const vh = viewportHeight()
    const h = el.offsetHeight
    const collapsed = collapsedHeight(el)
    const stops = [
      { to: collapsed, d: Math.abs(h - collapsed) },
      { to: '38dvh', d: Math.abs(h - vh * 0.38) },
      { to: '65dvh', d: Math.abs(h - vh * 0.65) },
    ]
    stops.sort((a, b) => a.d - b.d)
    setBottomHeight(stops[0].to)
  }, [])

  useEffect(() => {
    const handle = bottomRef.current?.querySelector('.drag-handle') as HTMLElement | null
    if (!handle) return

    const onTouchStart = (e: TouchEvent) => { onDragStart(e.touches[0].clientY) }
    const onTouchMove = (e: TouchEvent) => { e.preventDefault(); onDragMove(e.touches[0].clientY) }
    const onTouchEnd = () => { onDragEnd() }
    const onMouseDown = (e: MouseEvent) => { onDragStart(e.clientY) }
    const onMouseMove = (e: MouseEvent) => { onDragMove(e.clientY) }
    const onMouseUp = () => { onDragEnd() }

    handle.addEventListener('touchstart', onTouchStart, { passive: true })
    handle.addEventListener('touchmove', onTouchMove, { passive: false })
    handle.addEventListener('touchend', onTouchEnd)
    handle.addEventListener('touchcancel', onTouchEnd)
    handle.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)

    return () => {
      handle.removeEventListener('touchstart', onTouchStart)
      handle.removeEventListener('touchmove', onTouchMove)
      handle.removeEventListener('touchend', onTouchEnd)
      handle.removeEventListener('touchcancel', onTouchEnd)
      handle.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [onDragStart, onDragMove, onDragEnd])

  // If 'recent' is stored as activeTab (from old session), reset to 'light'
  useEffect(() => {
    if (activeTab === 'recent') setActiveTab('light')
  }, [activeTab, setActiveTab])

  // Debounced save of current settings to IndexedDB recent entry (2s after last change)
  useEffect(() => {
    if (!fileName || !originalImage) return
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      void persistCurrentEdits()
    }, 2000)
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    }
  }, [adjustments, masks, rotation, fileName, originalImage])

  // iOS can end the page any time once the app has left the screen: save now.
  // And if it did end it, save what the session has kept (persistCurrentEdits).
  useEffect(() => {
    void persistCurrentEdits()
    const save = () => { if (document.hidden) void persistCurrentEdits() }
    document.addEventListener('visibilitychange', save)
    return () => document.removeEventListener('visibilitychange', save)
  }, [])

  // Whatever one press or key changes (a slider's whole drag, a moved look) is
  // one Undo step. Holding a key down is one press.
  useEffect(() => {
    const onPress = (e: Event) => { if (!(e as KeyboardEvent).repeat) startUndoStep() }
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('keydown', onPress, true)
    return () => {
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('keydown', onPress, true)
    }
  }, [])

  // The liked photos, and L to like the open one, also in the photo viewer.
  useEffect(() => {
    if (!canLike()) return
    void loadLikes().catch((e) => console.warn('Couldn’t read the liked photos:', e))
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'l' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const t = e.target
      if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox')) return
      if (!dialogOpen()) toggleLike()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // D deletes the open photo, also in the photo viewer (the Mac app asks first).
  useEffect(() => {
    if (!canDelete()) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'd' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const t = e.target
      if (t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox')) return
      if (!dialogOpen()) void deletePhoto()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || dialogOpen()) return
      // The photo viewer has no editing: its keys mustn't change the photo.
      if (useModeStore.getState().mode === 'viewer') return

      switch (e.key.toLowerCase()) {
        case 'z':
          if (e.ctrlKey || e.metaKey) {
            e.shiftKey ? redo() : undo()
          } else {
            undo()
          }
          break
        case 'x':
          redo()
          break
        case 'r':
          if (!e.ctrlKey && !e.metaKey) resetAdjustments()
          break
        case '1': setActiveTab('light'); break
        case '2': setActiveTab('color'); break
        case '3': setActiveTab('hsl'); break
        case '4': setActiveTab('grading'); break
        case '5': setActiveTab('masks'); break
        case '6': setActiveTab('export'); break
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [undo, redo, resetAdjustments, setActiveTab])

  // ⌘C / ⌘V copy the open photo's settings and paste them onto another,
  // like the right-click menu, unless text is selected or being typed. The Mac
  // app's Edit menu turns them into copy/paste events; a browser (or a
  // disabled menu item) leaves them as key presses. Handle both, once.
  useEffect(() => {
    let last = { action: '', at: 0 }
    const inText = (t: EventTarget | null) =>
      t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ||
      (t instanceof HTMLElement && t.isContentEditable)
    const run = (action: 'copy' | 'paste', target: EventTarget | null): boolean => {
      if (inText(target) || !useEditorStore.getState().originalImage) return false
      if (action === 'copy' && (window.getSelection()?.toString() ?? '') !== '') return false
      const now = performance.now()
      if (last.action === action && now - last.at < 400) return true
      last = { action, at: now }
      if (action === 'copy') copyCurrentSettings()
      else pasteSettings()
      return true
    }
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
      const key = e.key.toLowerCase()
      if ((key === 'c' || key === 'v') && run(key === 'c' ? 'copy' : 'paste', e.target)) e.preventDefault()
    }
    const onClipboard = (e: ClipboardEvent) => {
      if (run(e.type as 'copy' | 'paste', e.target)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('copy', onClipboard)
    document.addEventListener('paste', onClipboard)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('copy', onClipboard)
      document.removeEventListener('paste', onClipboard)
    }
  }, [])

  // Arrow keys step to the previous/next photo in the current photo's folder,
  // or in the name-sorted Recent or Liked list it was opened from.
  // Only in the Mac app: a web page can't list a folder. Left/Right always
  // browse (as in Lightroom); Up/Down browse too, except on a focused slider,
  // which they nudge. Never while typing in a field.
  useEffect(() => {
    const browser = window.webkit?.messageHandlers?.rawEditorBrowse
    if (!browser) return
    const handleKeyDown = (e: KeyboardEvent) => {
      const step = BROWSE_STEP[e.key]
      if (!step || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const t = e.target
      if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return
      if (t instanceof HTMLElement && t.isContentEditable) return
      if (t instanceof HTMLInputElement && (t.type !== 'range' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) return
      e.preventDefault()
      if (dialogOpen()) return
      const { onlyLiked: likedOnly, photos } = useLikesStore.getState()
      const list = likedOnly ? arrowKeyList(photos, useSortStore.getState().liked) : []
      browser.postMessage(list.length > 0 ? { step, likedOnly, list } : { step, likedOnly })
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return (
    // The photo viewer hides the panels and histogram (App.css), keeping
    // them mounted so the editor comes back as it was.
    <div className={`editor${viewer ? ' editor--viewer' : ''}`} ref={editorRef}>
      <Toolbar />

      <div className="editor-main">
        <div className="editor-canvas-area">
          <Canvas />
          <Histogram />
          <LikeButton onPhoto />
        </div>

        {/* Desktop sidebar — all panels stacked, hidden on mobile via CSS */}
        <div className="editor-sidebar">
          <div className="sidebar-scroll">
            <AdjustmentPanel showAll />
            <SidebarSection tab="grading" title="Grading">
              <div className="sidebar-panel-content">
                <ColorGradingPanel showAll />
              </div>
            </SidebarSection>
            <SidebarSection tab="masks" title="Local Looks">
              <div className="sidebar-panel-content">
                <MaskPanel showAll />
              </div>
            </SidebarSection>
            <SidebarSection tab="export" title="Export">
              <div className="sidebar-panel-content">
                <ExportDialog showAll />
              </div>
            </SidebarSection>
          </div>
        </div>
      </div>

      {/* Mobile bottom panel — hidden on desktop via CSS */}
      <div
        className="editor-bottom"
        ref={bottomRef}
        style={bottomHeight != null ? { height: bottomHeight, maxHeight: 'none' } : undefined}
      >
        <div className="sheet-header">
          <div className="sheet-tools"><HistoryButtons /></div>
          <div className="drag-handle" onDoubleClick={() => {
            const vh = window.visualViewport?.height ?? window.innerHeight
            const current = bottomRef.current?.offsetHeight ?? 0
            setBottomHeight(current < vh * 0.5 ? '65dvh' : '38dvh')
          }}>
            <div className="drag-handle-bar" />
          </div>
          <div className="sheet-tools sheet-tools--end"><PhotoButtons /></div>
        </div>
        <div className="tab-bar">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="tab-content">
          <AdjustmentPanel />
          <ColorGradingPanel />
          <MaskPanel />
          <ExportDialog />
        </div>
      </div>

      <ShareProgress />
      <RenameDialog />

      {/* Loading overlay */}
      {isLoading && (
        <div className="loading-overlay">
          <div className="loading-spinner" />
          <span>Loading image...</span>
        </div>
      )}
    </div>
  )
}
