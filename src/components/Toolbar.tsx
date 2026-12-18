import { useEffect, useRef, useState } from 'react'
import { useEditorStore } from '../state/editor-store'
import { triggerFileInput } from '../utils/file-io'
import { getRecentFile, saveRecentFile } from '../utils/recent-files'
import { markEditBaseline, persistCurrentEdits } from '../utils/recent-edits'
import { RecentDropdown } from './RecentDropdown'
import { decodePhoto, photoShown, redecodeForHdr } from '../raw/decode-photo'
import { hasNativeDecoder, rememberAppFile } from '../raw/native-decode'
import { useHdrStore, wantHdr } from '../state/hdr-store'
import { canShare, sharePhoto } from '../utils/share'
import { useModeStore } from '../state/mode-store'
import { photoAcceptString, photoPickerTypes } from '../utils/photo-formats'
import { canPickNatively, pickNatively } from '../utils/native-pick'

// Map EXIF orientation to rotation degrees
function exifOrientationToRotation(orientation: number): number {
  switch (orientation) {
    case 3: return 180
    case 6: return 90
    case 8: return 270
    default: return 0
  }
}


// Loads run one at a time and only the newest waiting request runs. Arrow-key
// browsing can ask for several photos a second; overlapping loads would share
// the worker (one photo's pixels could land under another's name), and a
// superseded request is dropped before it even reads its file.
let loadQueue: Promise<void> = Promise.resolve()
let latestLoad = 0

// For switching the open photo between HDR and SDR: runs after the loads
// already queued, and not at all if a newer load is asked for first (that
// one decodes for the current HDR setting anyway). Doesn't drop queued loads.
function enqueueAfterLoads(job: () => Promise<void>): Promise<void> {
  const ticket = latestLoad
  const run = loadQueue.then(async () => {
    if (ticket === latestLoad) await job()
  })
  loadQueue = run.catch(() => {})
  return run
}

function enqueueLoad(job: () => Promise<void>): Promise<void> {
  const ticket = ++latestLoad
  const run = loadQueue.then(async () => {
    if (ticket !== latestLoad) return
    try {
      await job()
    } finally {
      if (ticket === latestLoad) useEditorStore.getState().setLoading(false)
    }
  })
  loadQueue = run.catch(() => {})
  return run
}

export function Toolbar() {
  const fileName = useEditorStore((s) => s.fileName)
  const [sharing, setSharing] = useState(false)
  const setImage = useEditorStore((s) => s.setImage)
  const setLoading = useEditorStore((s) => s.setLoading)
  const undo = useEditorStore((s) => s.undo)
  const redo = useEditorStore((s) => s.redo)
  const historyIndex = useEditorStore((s) => s.historyIndex)
  const historyLength = useEditorStore((s) => s.history.length)
  const toggleHistogram = useEditorStore((s) => s.toggleHistogram)
  const rotateImage = useEditorStore((s) => s.rotateImage)
  const hdrOn = useHdrStore(wantHdr)
  const rendererHdr = useHdrStore((s) => s.rendererHdr)
  const setHdrPref = useHdrStore((s) => s.setPref)
  const viewer = useModeStore((s) => s.mode === 'viewer')
  const setMode = useModeStore((s) => s.setMode)
  const hdrAvailable = useHdrStore((s) => s.available)
  // The open photo's format (DNG, JPEG, HEIC…), shown under "HDR" on the button.
  const format = photoFormatLabel(fileName)

  // `browse`: reached with the arrow keys. The current photo stays on screen
  // (no full-window overlay) until the next one is decoded, a photo that was
  // edited before comes back with its edits, and untouched photos aren't
  // added to Recent.
  const loadFile = async (file: File, handle: FileSystemFileHandle | null, browse = false) => {
    // Only show loading AFTER user has selected a file
    if (!browse) setLoading(true)

    const storeBefore = useEditorStore.getState()
    const isRestore = !browse && file.name === storeBefore.fileName && storeBefore.originalImage === null

    const result = await decodePhoto(file)

    // The editor auto-saves 2 s after the last change: save the outgoing
    // photo's latest edits now, before it's replaced. Saving must never keep
    // the next photo from showing.
    await persistCurrentEdits().catch(() => {})

    // Every photo comes back with its saved edits, however it's opened.
    const saved = await getRecentFile(file.name, file.size).catch(() => undefined)
    if (saved) {
      photoShown(file, result)
      useEditorStore.getState().restoreImage(result.data, result.width, result.height, saved)
      markEditBaseline(file.size)
      await saveRecentFile({ ...saved, handle: handle ?? saved.handle, openedAt: Date.now() }).catch(() => {})
      return
    }

    photoShown(file, result)
    setImage(result.data, result.width, result.height, file.name)

    let finalRotation = isRestore ? storeBefore.rotation : 0
    if (!isRestore) {
      const autoRotation = exifOrientationToRotation(result.orientation)
      if (autoRotation !== 0) {
        useEditorStore.setState({ rotation: autoRotation })
        finalRotation = autoRotation
      }
    }
    markEditBaseline(file.size)
    if (browse) return

    // Save/update recent entry
    const storeAfter = useEditorStore.getState()
    await saveRecentFile({
      fileName: file.name,
      fileSize: file.size,
      openedAt: Date.now(),
      handle,
      adjustments: isRestore ? storeBefore.adjustments : storeAfter.adjustments,
      masks: isRestore ? storeBefore.masks : [],
      rotation: finalRotation,
    })
  }

  const handleOpen = async () => {
    if (canPickNatively()) { pickNatively(); return }
    try {
      let file: File
      let handle: FileSystemFileHandle | null = null

      if (window.showOpenFilePicker) {
        try {
          const [h] = await window.showOpenFilePicker({ types: photoPickerTypes() })
          handle = h
          file = await h.getFile()
        } catch (e) {
          if ((e as Error).name === 'AbortError') return
          throw e
        }
      } else {
        const f = await triggerFileInput(photoAcceptString())
        if (!f) return
        file = f
      }

      await enqueueLoad(() => loadFile(file, handle))
    } catch (e) {
      alert(`Failed to load image: ${e instanceof Error ? e.message : e}`)
    }
  }

  // The HDR button, or the window moving to a screen with(out) HDR: show the
  // open photo's other version, keeping its edits. Queued like a load, so
  // it can't interleave with one.
  useEffect(() => useHdrStore.subscribe((s) => {
    if (!s.available || wantHdr(s) === s.decoded) return
    void enqueueAfterLoads(redecodeForHdr).catch((e) => {
      console.warn('Switching HDR failed:', e)
    })
  }), [])

  // Native Mac wrapper hook: opens a file the app serves at `url` — one
  // opened from Finder ("Open With", the Dock icon; `viewer`), File ▸ Open…
  // or Recent, or, with `browse`, the next/previous photo in its folder
  // (arrow keys).
  // Absent in normal browsers — nothing calls it there.
  const loadFileRef = useRef(loadFile)
  loadFileRef.current = loadFile
  useEffect(() => {
    window.__rawEditorOpenURL = (url, name, browse, viewer) => {
      // Opened from Finder: show it in the photo viewer.
      if (viewer) useModeStore.getState().setMode('viewer')
      return enqueueLoad(async () => {
        const res = await fetch(url)
        if (!res.ok) throw new Error(`couldn't read ${name}`)
        const file = new File([await res.blob()], name)
        rememberAppFile(file, url)
        await loadFileRef.current(file, null, browse)
      }).catch((e) => {
        alert(`Failed to load image: ${e instanceof Error ? e.message : e}`)
      })
    }
    return () => { delete window.__rawEditorOpenURL }
  }, [])

  return (
    <div className="toolbar">
      <div className="toolbar-left">
        <button className="toolbar-btn toolbar-btn--primary" onClick={() => void handleOpen()} title="Open file">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
          <span className="toolbar-label">Open</span>
        </button>
        <RecentDropdown />
      </div>

      <div className="toolbar-center">
        {fileName && <span className="toolbar-filename">{fileName}</span>}
      </div>

      <div className="toolbar-right">
        {/* Editing tools: the editor only. HDR, View/Edit and Share come last,
            so they stay in place when you switch between viewer and editor. */}
        {!viewer && <>
        <button
          className="toolbar-btn"
          onClick={undo}
          disabled={historyIndex < 0}
          title="Undo (Z)"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 7v6h6" /><path d="M3 13a9 9 0 1 0 3-7.7L3 7" />
          </svg>
        </button>
        <button
          className="toolbar-btn"
          onClick={redo}
          disabled={historyIndex >= historyLength - 1}
          title="Redo (X)"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: 'scaleX(-1)' }}>
            <path d="M3 7v6h6" /><path d="M3 13a9 9 0 1 0 3-7.7L3 7" />
          </svg>
        </button>
        <button className="toolbar-btn" onClick={rotateImage} title="Rotate 90°">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 2v6h-6" /><path d="M21 8A9 9 0 0 0 6.67 5.27L3 9" /><path d="M3 22v-6h6" /><path d="M3 16a9 9 0 0 0 14.33 2.73L21 15" />
          </svg>
        </button>
        <button className="toolbar-btn" onClick={toggleHistogram} title="Toggle histogram">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="12" width="4" height="8" /><rect x="10" y="6" width="4" height="14" /><rect x="17" y="2" width="4" height="18" />
          </svg>
        </button>
        </>}
        {/* HDR needs the Mac app's decoder; a browser only gets SDR photos. */}
        {hasNativeDecoder() && <button
          className={`toolbar-btn toolbar-hdr${hdrOn ? ' toolbar-hdr--on' : ''}`}
          onClick={() => setHdrPref(hdrOn ? 'off' : 'on')}
          disabled={!rendererHdr}
          aria-pressed={hdrOn}
          title={!rendererHdr
            ? 'HDR needs WebGPU, which isn’t available here'
            : hdrOn
              ? 'HDR on: photos that have it show their brighter-than-white highlights. Click for SDR.'
              : 'HDR off. Click to show the HDR highlights of photos that have them.'}
        >
          <span className="toolbar-hdr-label">HDR</span>
          {format && (
            <span
              className={`toolbar-hdr-format${hdrAvailable ? ' toolbar-hdr-format--hdr' : ''}`}
              title={hdrAvailable ? `This ${format} has HDR` : `This ${format} has no HDR`}
            >
              {format}
            </span>
          )}
        </button>}
        <div className="toolbar-mode" role="group" aria-label="Mode">
          <button
            className={`toolbar-mode-btn${viewer ? ' toolbar-mode-btn--on' : ''}`}
            onClick={() => setMode('viewer')}
            aria-pressed={viewer}
            title="View: the photo fills the window"
          >
            View
          </button>
          <button
            className={`toolbar-mode-btn${viewer ? '' : ' toolbar-mode-btn--on'}`}
            onClick={() => setMode('editor')}
            aria-pressed={!viewer}
            title="Edit: show the editing tools"
          >
            Edit
          </button>
        </div>
        {/* The macOS share menu, like Share in Photos or Preview (Mac app only). */}
        {canShare() && <button
          className="toolbar-btn toolbar-share"
          onClick={(e) => {
            const anchor = e.currentTarget.getBoundingClientRect()
            setSharing(true)
            sharePhoto(anchor)
              .catch((err) => alert(`Couldn’t share the photo: ${err instanceof Error ? err.message : err}`))
              .finally(() => setSharing(false))
          }}
          disabled={!fileName || sharing}
          aria-busy={sharing}
          aria-label="Share"
          title={sharing ? 'Preparing the photo…' : 'Share: AirDrop, Messages, Mail and more'}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M8 10H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-2" />
          </svg>
        </button>}
      </div>
    </div>
  )
}

/** "DNG", "JPEG", "HEIC"… from a file name; null with no photo open. */
function photoFormatLabel(fileName: string | null | undefined): string | null {
  const ext = fileName?.split('.').pop()?.toLowerCase()
  if (!fileName || !ext || ext === fileName.toLowerCase()) return null
  const names: Record<string, string> = { jpg: 'JPEG', jpeg: 'JPEG', tif: 'TIFF', tiff: 'TIFF', heif: 'HEIF', hif: 'HEIF', jxl: 'JPEG XL', jp2: 'JPEG 2000' }
  return names[ext] ?? ext.toUpperCase()
}
