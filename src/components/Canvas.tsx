import { useRef, useEffect, useCallback, useState } from 'react'
import { createRenderer } from '../engine/create-renderer'
import { GpuPipeline } from '../engine/gpu-pipeline'
import type { Renderer } from '../engine/renderer'
import { useEditorStore } from '../state/editor-store'
import { screenShowsHdr, useHdrStore } from '../state/hdr-store'
import { hasNativeDecoder } from '../raw/native-decode'
import { MaskOverlay } from './MaskOverlay'
import { PickOverlay } from './PickOverlay'
import { layerAdjustments, layerIndex, useQualifierStore } from '../state/qualifier-store'
import { createPortal } from 'react-dom'
import { SettingsMenu, type SettingsMenuState } from './SettingsMenu'
import type { MaskAdjustments, MaskShape } from '../masks/types'

let pipeline: Renderer | null = null

export function getPipeline(): Renderer | null {
  return pipeline
}

// Module-level mask worker
const maskWorker = new Worker(new URL('../masks/mask-worker.ts', import.meta.url), { type: 'module' })

// Zoom change for one wheel event.
// A mouse wheel sends one event per notch: keep the original 10% step for
// those (legacy wheelDelta is a multiple of 120, or deltaMode is lines/pages).
// Trackpads, Magic Mouse and smooth-scrolling utilities instead send dozens of
// small pixel deltas per gesture plus momentum; a fixed 10% per event shot the
// zoom straight to its 0.1×/10× limits, so scale those by distance travelled.
// ctrlKey + wheel is a trackpad pinch in Chromium/Firefox.
function wheelZoomFactor(e: WheelEvent): number {
  if (e.deltaY === 0) return 1 // horizontal-only scroll: no zoom
  const legacyDelta = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
  const isNotch = e.deltaMode !== 0 ||
    (typeof legacyDelta === 'number' && legacyDelta !== 0 && legacyDelta % 120 === 0)
  if (isNotch && !e.ctrlKey) return e.deltaY > 0 ? 0.9 : 1.1
  const px = Math.max(-100, Math.min(100, e.deltaY))
  return Math.exp(-px * (e.ctrlKey ? 0.01 : 0.0015))
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const MAX_ZOOM = 10
const DOUBLE_TAP_ZOOM = 2.5

/** The layer whose qualifier's selection is shown, if it has one. */
const shownSelection = () => {
  const { peeking, showing } = useQualifierStore.getState()
  const layer = peeking ?? showing
  return layer !== null && layerAdjustments(layer)?.qualifier ? layer : null
}

interface MaskPayload {
  masks: { shape: MaskShape; inverted: boolean }[]
  width: number
  height: number
}

export function Canvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef<number>(0)
  const fingersDownRef = useRef(0) // on the photo

  // Coalesce mask-worker calls: at most one message in-flight at any time.
  // While the worker is busy, incoming shape updates overwrite `pending`
  // so the worker always processes the *latest* shape on its next cycle
  // instead of serving a stale backlog. This is what makes mask drags
  // feel snappy on large (8MP+) images.
  const workerBusyRef = useRef(false)
  const pendingPayloadRef = useRef<MaskPayload | null>(null)
  // Geometry signature of the last rasterized mask set. Mask *adjustment*
  // edits (exposure, HSL… on a mask) also replace the `masks` array, but they
  // don't change any raster — skip re-rasterizing and re-uploading then.
  const maskGeometryKeyRef = useRef<string | null>(null)

  const originalImage = useEditorStore((s) => s.originalImage)
  const fileName = useEditorStore((s) => s.fileName)
  const imageWidth = useEditorStore((s) => s.imageWidth)
  const imageHeight = useEditorStore((s) => s.imageHeight)
  const masks = useEditorStore((s) => s.masks)
  const showBeforeAfter = useEditorStore((s) => s.showBeforeAfter)
  const zoom = useEditorStore((s) => s.zoom)
  const panX = useEditorStore((s) => s.panX)
  const panY = useEditorStore((s) => s.panY)
  const hdrDecoded = useHdrStore((s) => s.decoded)
  const hdrAvailable = useHdrStore((s) => s.available)
  const hdrPeak = useHdrStore((s) => s.peak)
  const screenHdr = useHdrStore(screenShowsHdr)
  const rendererHdr = useHdrStore((s) => s.rendererHdr)
  // Bumped when a renderer is ready (it starts asynchronously), so the image
  // and masks are uploaded to it.
  const [rendererReady, setRendererReady] = useState(0)
  // Right-click (two-finger click) menu: copy/paste settings, presets.
  const [menu, setMenu] = useState<SettingsMenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  // Start the renderer: WebGPU where available (HDR), else WebGL. If the GPU
  // device is lost, a new one takes over the same canvas.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    let current: Renderer | null = null
    const start = () => {
      createRenderer(canvas).then((r) => {
        if (cancelled) { r.destroy(); return }
        current = r
        pipeline = r
        if (r instanceof GpuPipeline) {
          r.onLost = () => {
            if (cancelled || pipeline !== r) return
            pipeline = null
            current = null
            start()
          }
        }
        useHdrStore.getState().setRendererHdr(r.hdrDisplay)
        setRendererReady((n) => n + 1)
      }).catch((e) => console.error('No renderer:', e))
    }
    start()
    return () => {
      cancelled = true
      current?.destroy()
      if (pipeline === current) pipeline = null
    }
  }, [])

  // Upload image when it changes
  useEffect(() => {
    if (!pipeline || !originalImage) return
    pipeline.uploadImage(originalImage, imageWidth, imageHeight)
    // uploadImage drops all mask layers, so the mask effect below (which runs
    // after this one) must rasterize again even if the geometry is unchanged.
    maskGeometryKeyRef.current = null
  }, [originalImage, imageWidth, imageHeight, rendererReady])

  // Helper: send a payload to the worker, coalescing if one is already in flight
  const postMaskPayload = useCallback((payload: MaskPayload) => {
    if (workerBusyRef.current) {
      // Overwrite any pending payload — we only ever care about the latest shape
      pendingPayloadRef.current = payload
      return
    }
    workerBusyRef.current = true
    maskWorker.postMessage(payload)
  }, [])

  // Register the worker response handler exactly once; it drains the
  // pending payload ref if any updates came in while it was busy.
  useEffect(() => {
    maskWorker.onmessage = (e: MessageEvent) => {
      if (pipeline) {
        const data = e.data as { rasters: (Uint8Array | ArrayBuffer)[] }
        const rasters = data.rasters.map((r) =>
          r instanceof ArrayBuffer ? new Uint8Array(r) : (r as Uint8Array),
        )
        pipeline.updateMaskLayers(rasters)
        cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(render)
      }

      // Drain pending: if drags happened while we were rasterizing, send the
      // most recent one now. Otherwise clear the busy flag.
      if (pendingPayloadRef.current) {
        const next = pendingPayloadRef.current
        pendingPayloadRef.current = null
        // workerBusyRef stays true — we're immediately posting again
        maskWorker.postMessage(next)
      } else {
        workerBusyRef.current = false
      }
    }
    return () => { maskWorker.onmessage = null }
  }, [])

  // Trigger mask rasterization when masks change — via the coalescing queue
  useEffect(() => {
    if (!pipeline || !originalImage) return

    const enabledMasks = masks.filter((m) => m.enabled)

    if (enabledMasks.length === 0) {
      // Clear any in-flight/pending work, then immediately drop mask layers
      pendingPayloadRef.current = null
      maskGeometryKeyRef.current = null
      pipeline.updateMaskLayers([])
      return
    }

    const payload: MaskPayload = {
      masks: enabledMasks.map((m) => ({ shape: m.shape, inverted: m.inverted })),
      width: imageWidth,
      height: imageHeight,
    }
    const key = JSON.stringify(payload)
    if (key === maskGeometryKeyRef.current) return
    maskGeometryKeyRef.current = key

    postMaskPayload(payload)
  }, [masks, imageWidth, imageHeight, originalImage, postMaskPayload, rendererReady])

  // Render loop — reads from store directly to avoid closure dependencies
  const render = useCallback(() => {
    if (!pipeline || !containerRef.current) return

    // Read current state directly from store (no closure dependency)
    const state = useEditorStore.getState()
    if (!state.originalImage) return

    const container = containerRef.current
    const dpr = window.devicePixelRatio || 1
    const { imageWidth, imageHeight, rotation, zoom, masks, adjustments, showBeforeAfter } = state

    const isRotated = rotation === 90 || rotation === 270
    const effectiveW = isRotated ? imageHeight : imageWidth
    const effectiveH = isRotated ? imageWidth : imageHeight
    const containerW = container.clientWidth
    const containerH = container.clientHeight
    const aspectRatio = effectiveW / effectiveH
    let displayW: number, displayH: number

    if (containerW / containerH > aspectRatio) {
      displayH = containerH
      displayW = containerH * aspectRatio
    } else {
      displayW = containerW
      displayH = containerW / aspectRatio
    }

    let canvasW = Math.round(displayW * dpr * zoom)
    let canvasH = Math.round(displayH * dpr * zoom)

    // Cap the backing store: pixels beyond the image's native resolution (or
    // 4096px) add no detail, and an uncapped dpr×zoom allocation can exhaust
    // GPU memory and lose the WebGL context on phones.
    const maxW = Math.min(effectiveW, 4096)
    const maxH = Math.min(effectiveH, 4096)
    const cap = Math.min(1, maxW / canvasW, maxH / canvasH)
    if (cap < 1) {
      canvasW = Math.round(canvasW * cap)
      canvasH = Math.round(canvasH * cap)
    }

    // Each enabled mask gets its own composite pass with its own adjustments
    const enabledMasks = masks.filter((m) => m.enabled)
    const maskLayerAdjustments: MaskAdjustments[] = enabledMasks.map((m) => m.adjustments)

    // An HDR photo keeps its brighter-than-white highlights; on screen they're
    // fitted into what the window's screen can show.
    const hdr = useHdrStore.getState()
    pipeline.render(adjustments, maskLayerAdjustments, canvasW, canvasH, showBeforeAfter, rotation, {
      hdr: hdr.decoded,
      display: true,
      headroom: hdr.screenHeadroom,
    }, layerIndex(shownSelection()))
  }, []) // Empty deps — reads from store directly

  // Subscribe to store changes and re-render
  useEffect(() => {
    // Render once immediately
    const frame = requestAnimationFrame(render)

    // Re-render only when something the GPU pass reads changes — not on
    // UI-only updates (active tab, loading flag, history, histogram toggle,
    // active mask selection, pan which is a CSS transform).
    const unsub = useEditorStore.subscribe((s, prev) => {
      if (
        s.originalImage === prev.originalImage &&
        s.imageWidth === prev.imageWidth &&
        s.imageHeight === prev.imageHeight &&
        s.adjustments === prev.adjustments &&
        s.masks === prev.masks &&
        s.rotation === prev.rotation &&
        s.zoom === prev.zoom &&
        s.showBeforeAfter === prev.showBeforeAfter
      ) return
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(render)
    })

    const redraw = () => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(render)
    }
    const unsubQualifier = useQualifierStore.subscribe((s, prev) => {
      if (s.showing !== prev.showing || s.peeking !== prev.peeking) redraw()
    })

    const unsubHdr = useHdrStore.subscribe((s, prev) => {
      if (s.decoded === prev.decoded && s.screenHeadroom === prev.screenHeadroom) return
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(render)
    })

    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(rafRef.current)
      unsub()
      unsubQualifier()
      unsubHdr()
    }
  }, [render, rendererReady])

  // Re-render when the container resizes (bottom-sheet drag, orientation
  // change, URL bar show/hide) — store subscriptions can't see layout changes,
  // so without this the backing resolution goes stale until the next edit.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(render)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [render])

  // Zooms and moves the photo, never past its own edges: one that fits stays in
  // the middle, and a zoomed one keeps filling the space. Pan is in the photo's
  // own pixels, before the zoom (the canvas's CSS transform).
  const setView = useCallback((zoom: number, panX: number, panY: number) => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return
    zoom = clamp(zoom, 0.1, MAX_ZOOM)
    const limit = (size: number, room: number) => Math.max(0, (size * zoom - room) / 2 / zoom)
    const maxX = limit(canvas.offsetWidth, container.clientWidth)
    const maxY = limit(canvas.offsetHeight, container.clientHeight)
    useEditorStore.getState().setView(zoom, clamp(panX, -maxX, maxX), clamp(panY, -maxY, maxY))
  }, [])

  // The same when the photo or the space for it changes (rotating, another
  // photo, the panel dragged up).
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const { zoom, panX, panY } = useEditorStore.getState()
      setView(zoom, panX, panY)
    })
    observer.observe(canvasRef.current!)
    observer.observe(containerRef.current!)
    return () => observer.disconnect()
  }, [setView])

  // Zoom with the mouse wheel or a trackpad
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      const { zoom, panX, panY } = useEditorStore.getState()
      setView(zoom * wheelZoomFactor(e), panX, panY)
    }

    // Trackpad pinch in Safari / WKWebView arrives as WebKit gesture events
    // (scale is relative to the start of the pinch). On iOS the same pinch
    // also fires touch events, which already zoom (below).
    let gestureStartZoom = 1
    const handleGestureStart = (e: Event) => {
      if (fingersDownRef.current > 0) return
      e.preventDefault()
      gestureStartZoom = useEditorStore.getState().zoom
    }
    const handleGestureChange = (e: Event) => {
      if (fingersDownRef.current > 0) return
      e.preventDefault()
      const scale = (e as Event & { scale?: number }).scale
      if (typeof scale === 'number' && scale > 0) {
        const { panX, panY } = useEditorStore.getState()
        setView(gestureStartZoom * scale, panX, panY)
      }
    }

    canvas.addEventListener('wheel', handleWheel, { passive: false })
    canvas.addEventListener('gesturestart', handleGestureStart, { passive: false })
    canvas.addEventListener('gesturechange', handleGestureChange, { passive: false })
    return () => {
      canvas.removeEventListener('wheel', handleWheel)
      canvas.removeEventListener('gesturestart', handleGestureStart)
      canvas.removeEventListener('gesturechange', handleGestureChange)
    }
  }, [setView])

  // Touch: drag and pinch to move and zoom, double-tap to zoom in and back
  // out, press and hold to see the original.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // The fingers on the photo (not on a look's handles, or on a slider at the
    // same time): their middle, from the middle of the photo's space, and how
    // far apart they are (0 for one finger).
    const fingers = (e: TouchEvent) => {
      const touches = [...e.touches].filter(({ target }) =>
        container.contains(target as Node) && !(target as Element).closest('.mask-overlay, .pick-overlay'))
      fingersDownRef.current = touches.length
      if (touches.length === 0) return null
      const box = container.getBoundingClientRect()
      const [a, b = a] = touches
      return {
        count: touches.length,
        x: (a.clientX + b.clientX) / 2 - box.left - box.width / 2,
        y: (a.clientY + b.clientY) / 2 - box.top - box.height / 2,
        spread: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      }
    }
    type Fingers = NonNullable<ReturnType<typeof fingers>>

    let last: Fingers | null = null
    // One finger that hasn't moved yet: can still be a tap or a long press.
    let still: (Fingers & { at: number }) | null = null
    let lastTap: { x: number; y: number; at: number } | null = null
    let holdTimer: ReturnType<typeof setTimeout>
    const near = (a: { x: number; y: number }, b: { x: number; y: number }, distance: number) =>
      Math.hypot(a.x - b.x, a.y - b.y) < distance
    const showOriginal = (show: boolean) => {
      const store = useEditorStore.getState()
      if (store.showBeforeAfter !== show) store.setShowBeforeAfter(show)
    }

    // Zooms and moves so what was under `from` ends up under `to`.
    const follow = (from: { x: number; y: number }, to: { x: number; y: number }, scale: number) => {
      const { zoom, panX, panY } = useEditorStore.getState()
      const next = clamp(zoom * scale, 1, MAX_ZOOM)
      setView(next, panX + to.x / next - from.x / zoom, panY + to.y / next - from.y / zoom)
    }

    const handleStart = (e: TouchEvent) => {
      last = fingers(e)
      clearTimeout(holdTimer)
      still = last?.count === 1 ? { ...last, at: e.timeStamp } : null
      if (still) holdTimer = setTimeout(() => { still = null; showOriginal(true) }, 300)
      else showOriginal(false)
    }

    const handleMove = (e: TouchEvent) => {
      e.preventDefault()
      const now = fingers(e)
      if (still && now && !near(still, now, 8)) {
        clearTimeout(holdTimer)
        still = null
      }
      if (last && now && !still && !useEditorStore.getState().showBeforeAfter) {
        follow(last, now, last.spread && now.spread ? now.spread / last.spread : 1)
        last = now
      }
    }

    const handleEnd = (e: TouchEvent) => {
      clearTimeout(holdTimer)
      showOriginal(false)
      const tap = e.type === 'touchend' ? still : null
      still = null
      last = fingers(e)
      if (!tap) { lastTap = null; return }
      if (lastTap && e.timeStamp - lastTap.at < 350 && near(lastTap, tap, 40)) {
        lastTap = null
        if (useEditorStore.getState().zoom > 1.01) setView(1, 0, 0)
        else follow(tap, tap, DOUBLE_TAP_ZOOM)
      } else {
        lastTap = { x: tap.x, y: tap.y, at: e.timeStamp }
      }
    }

    container.addEventListener('touchstart', handleStart, { passive: true })
    container.addEventListener('touchmove', handleMove, { passive: false })
    container.addEventListener('touchend', handleEnd, { passive: true })
    container.addEventListener('touchcancel', handleEnd, { passive: true })
    return () => {
      clearTimeout(holdTimer)
      container.removeEventListener('touchstart', handleStart)
      container.removeEventListener('touchmove', handleMove)
      container.removeEventListener('touchend', handleEnd)
      container.removeEventListener('touchcancel', handleEnd)
    }
  }, [setView])

  // Zoom commands for the native Mac app's View menu (⌘+ / ⌘− / ⌘0).
  useEffect(() => {
    window.__rawEditorZoom = (action) => {
      const { zoom, panX, panY } = useEditorStore.getState()
      if (action === 'fit') setView(1, 0, 0)
      else setView(zoom * (action === 'in' ? 1.25 : 0.8), panX, panY)
    }
    return () => { delete window.__rawEditorZoom }
  }, [setView])

  // Hold the mouse button down for before/after
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let pressTimer: ReturnType<typeof setTimeout>

    // Left button only: a right-click or Control-click opens the settings menu.
    const handleDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey) return
      pressTimer = setTimeout(() => {
        useEditorStore.getState().setShowBeforeAfter(true)
      }, 300)
    }

    const handleUp = () => {
      clearTimeout(pressTimer)
      useEditorStore.getState().setShowBeforeAfter(false)
    }

    canvas.addEventListener('mousedown', handleDown)
    canvas.addEventListener('mouseup', handleUp)
    canvas.addEventListener('mouseleave', handleUp)

    return () => {
      canvas.removeEventListener('mousedown', handleDown)
      canvas.removeEventListener('mouseup', handleUp)
      canvas.removeEventListener('mouseleave', handleUp)
    }
  }, [])

  return (
    <div
      ref={containerRef}
      className="canvas-container"
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        background: 'var(--bg-canvas)',
        touchAction: 'none',
        position: 'relative',
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        if (originalImage) setMenu({ x: e.clientX, y: e.clientY, target: { kind: 'photo' } })
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          maxWidth: '100%',
          maxHeight: '100%',
          objectFit: 'contain',
          transform: `scale(${zoom}) translate(${panX}px, ${panY}px)`,
          transformOrigin: 'center',
          imageRendering: zoom > 2 ? 'pixelated' : 'auto',
        }}
      />
      <MaskOverlay containerRef={containerRef} />
      <PickOverlay canvasRef={canvasRef} renderer={getPipeline} redraw={() => {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = requestAnimationFrame(render)
      }} />
      {!originalImage && (
        <div className="canvas-empty-state">
          <svg className="canvas-empty-icon" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            <circle cx="8.5" cy="8.5" r="1.5"/>
            <polyline points="21 15 16 10 5 21"/>
          </svg>
          {fileName ? (
            <>
              <span className="canvas-empty-text">Re-open <strong>{fileName}</strong> to restore your edits</span>
              <span className="canvas-empty-subtext">Your adjustments are saved — the image is never stored for privacy</span>
            </>
          ) : (
            <span className="canvas-empty-text">Open a RAW or JPEG file to begin</span>
          )}
        </div>
      )}
      {showBeforeAfter && (
        <div className="canvas-badge">ORIGINAL</div>
      )}
      {originalImage && hasNativeDecoder() && (
        <HdrBadge decoded={hdrDecoded} available={hdrAvailable} peak={hdrPeak} screenHdr={screenHdr} rendererHdr={rendererHdr} />
      )}
      {menu && createPortal(<SettingsMenu menu={menu} onClose={closeMenu} />, document.body)}
    </div>
  )
}

// Says whether the photo on screen is its HDR or SDR version, and why.
function HdrBadge({ decoded, available, peak, screenHdr, rendererHdr }: {
  decoded: boolean
  available: boolean
  peak: number
  screenHdr: boolean
  rendererHdr: boolean
}) {
  let title: string
  if (decoded && screenHdr) {
    title = peak > 1.05
      ? `HDR: highlights up to ${peak.toFixed(1)}× brighter than SDR white`
      : 'HDR version of this photo (this one has no highlights above SDR white)'
  } else if (decoded) {
    title = 'HDR version, but this display is in SDR mode, so its highlights are compressed to fit. ' +
      'To see HDR, turn on High Dynamic Range for this display in System Settings › Displays, ' +
      'or move the window to a screen that shows HDR.'
  } else if (available) {
    title = 'SDR version. This photo has HDR highlights: turn on HDR in the toolbar to see them.'
  } else {
    title = rendererHdr ? 'SDR: this photo has no HDR version.' : 'SDR: HDR needs WebGPU, which isn’t available here.'
  }
  return (
    <div className={`canvas-hdr-badge${decoded ? ' canvas-hdr-badge--hdr' : ''}`} title={title}>
      {decoded ? 'HDR' : 'SDR'}
      {decoded && !screenHdr && <span className="canvas-hdr-badge-note">SDR display</span>}
    </div>
  )
}

