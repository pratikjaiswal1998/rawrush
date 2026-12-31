import { useRef, useEffect, useCallback, useState } from 'react'
import { createRenderer } from '../engine/create-renderer'
import { GpuPipeline } from '../engine/gpu-pipeline'
import type { Renderer } from '../engine/renderer'
import { useEditorStore } from '../state/editor-store'
import { screenShowsHdr, useHdrStore } from '../state/hdr-store'
import { hasNativeDecoder } from '../raw/native-decode'
import { MaskOverlay } from './MaskOverlay'
import { createPortal } from 'react-dom'
import { SettingsMenu, type SettingsMenuState } from './SettingsMenu'
import type { MaskAdjustments, MaskShape } from '../masks/types'

let pipeline: Renderer | null = null

export function getPipeline(): Renderer | null {
  return pipeline
}

// Module-level mask worker
const maskWorker = new Worker(new URL('../masks/mask-worker.ts', import.meta.url), { type: 'module' })

// What a wheel event comes from: fingers on a trackpad or Magic Mouse, a mouse
// wheel turning notch by notch, or a mouse that scrolls smoothly. The Mac app
// says (main.swift). Elsewhere, a notch is an event with deltaMode lines or
// pages, or a legacy wheelDelta that's a multiple of 120. Fingers can hit such
// a number too, so the first event decides for a whole scroll.
const lastScroll = { at: -Infinity, source: 'fingers' as 'fingers' | 'wheel' }
function scrollSource(e: WheelEvent): 'fingers' | 'wheel' | 'smooth' {
  if (window.__rawRushScroll) return window.__rawRushScroll
  if (e.timeStamp - lastScroll.at > 250) {
    const legacyDelta = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY
    const isNotch = e.deltaMode !== 0 ||
      (typeof legacyDelta === 'number' && legacyDelta !== 0 && legacyDelta % 120 === 0)
    lastScroll.source = isNotch ? 'wheel' : 'fingers'
  }
  lastScroll.at = e.timeStamp
  return lastScroll.source
}

// Zoom change for one wheel event: 10% for a mouse wheel's notch. Everything
// else sends dozens of small deltas per gesture plus momentum, so those count
// by distance travelled. ctrlKey is a trackpad pinch in Chromium/Firefox.
function wheelZoomFactor(e: WheelEvent): number {
  if (e.deltaY === 0) return 1 // horizontal-only scroll: no zoom
  if (scrollSource(e) === 'wheel' && !e.ctrlKey) return e.deltaY > 0 ? 0.9 : 1.1
  const px = Math.max(-100, Math.min(100, e.deltaY))
  return Math.exp(-px * (e.ctrlKey ? 0.01 : 0.0015))
}

// How many pixels the canvas needs to show the photo at its size on screen.
function canvasSize(container: HTMLElement): { width: number; height: number } {
  const { imageWidth, imageHeight, rotation, zoom } = useEditorStore.getState()
  const dpr = window.devicePixelRatio || 1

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

  // Zoomed out, it keeps the size it has when the photo fits: with fewer pixels
  // than its space, the canvas's box would shrink on top of its scale.
  const width = Math.round(displayW * dpr * Math.max(1, zoom))
  const height = Math.round(displayH * dpr * Math.max(1, zoom))

  // Cap the backing store: pixels beyond the image's native resolution (or
  // 4096px) add no detail, and an uncapped dpr×zoom allocation can exhaust
  // GPU memory and lose the WebGL context on phones.
  const maxW = Math.min(effectiveW, 4096)
  const maxH = Math.min(effectiveH, 4096)
  const cap = Math.min(1, maxW / width, maxH / height)
  return cap < 1
    ? { width: Math.round(width * cap), height: Math.round(height * cap) }
    : { width, height }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const MIN_ZOOM = 0.1
const MAX_ZOOM = 10
const DOUBLE_TAP_ZOOM = 2.5
const touchScreen = window.matchMedia('(pointer: coarse)').matches
const MIDDLE = { x: 0, y: 0 }

/** Page pixels from the middle of the photo's space. */
interface Point { x: number; y: number }

const near = (a: Point, b: Point, distance: number) => Math.hypot(a.x - b.x, a.y - b.y) < distance

interface MaskPayload {
  masks: { shape: MaskShape; inverted: boolean }[]
  width: number
  height: number
}

export function Canvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef<number>(0)
  const fingersDownRef = useRef(0) // in the photo's space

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

    const { rotation, masks, adjustments, showBeforeAfter } = state
    const { width: canvasW, height: canvasH } = canvasSize(containerRef.current)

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
    })
  }, []) // Empty deps — reads from store directly

  // Subscribe to store changes and re-render
  useEffect(() => {
    // Render once immediately
    const frame = requestAnimationFrame(render)
    const renderSoon = () => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(render)
    }
    let zoomTimer: ReturnType<typeof setTimeout>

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
        s.showBeforeAfter === prev.showBeforeAfter
      ) {
        if (s.zoom === prev.zoom || !containerRef.current || !canvasRef.current) return
        const morePixels = canvasSize(containerRef.current).width / canvasRef.current.width
        clearTimeout(zoomTimer)
        if (morePixels === 1) return
        // Drawing a big photo at a new size is slow, and WebKit on the Mac
        // drops the parts of a pinch that come in meanwhile. So there, only
        // scale the canvas (CSS), and draw when the zooming stops or when it
        // gets blurry.
        if (!touchScreen && morePixels < 2) {
          zoomTimer = setTimeout(renderSoon, 100)
          return
        }
      }
      renderSoon()
    })

    const unsubHdr = useHdrStore.subscribe((s, prev) => {
      if (s.decoded === prev.decoded && s.screenHeadroom === prev.screenHeadroom) return
      renderSoon()
    })

    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(rafRef.current)
      clearTimeout(zoomTimer)
      unsub()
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

  // Zooms and moves the photo. Pan is a part of the photo's own size (the
  // canvas's CSS transform), so the same part of it stays in the middle when
  // the space for it changes. A zoomed photo keeps covering the place it has
  // when it fits: so every spot can stay under the pointer, also one of a tall
  // photo in a wide window. On a touch screen it keeps filling the space.
  const setView = useCallback((zoom: number, panX: number, panY: number) => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas?.offsetWidth || !container) return
    zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM)
    const limit = (size: number, room: number) =>
      Math.max(0, (1 - (touchScreen ? room / size : 1) / zoom) / 2)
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

  // Where a mouse, trackpad or finger is in the photo's space.
  const pointAt = useCallback((e: { clientX: number; clientY: number }): Point => {
    const box = containerRef.current!.getBoundingClientRect()
    return { x: e.clientX - box.left - box.width / 2, y: e.clientY - box.top - box.height / 2 }
  }, [])

  // Zooms and moves so what was under `from` ends up under `to`: with the same
  // point for both, it zooms in on that spot.
  const follow = useCallback((from: Point, to: Point, scale = 1, minZoom = MIN_ZOOM) => {
    const canvas = canvasRef.current
    const { originalImage, zoom, panX, panY } = useEditorStore.getState()
    if (!canvas?.offsetWidth || !originalImage) return
    const next = clamp(zoom * scale, minZoom, MAX_ZOOM)
    setView(
      next,
      panX + (to.x / next - from.x / zoom) / canvas.offsetWidth,
      panY + (to.y / next - from.y / zoom) / canvas.offsetHeight,
    )
  }, [setView])

  // Trackpad and mouse wheel: zoom in on the spot under the pointer, and move
  // the photo with two fingers. Anywhere in the photo's space, so also over a
  // look's handles.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (scrollSource(e) === 'fingers' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        follow(MIDDLE, { x: -e.deltaX, y: -e.deltaY })
      } else {
        const point = pointAt(e)
        follow(point, point, wheelZoomFactor(e))
      }
    }

    // Trackpad pinch in Safari / WKWebView arrives as WebKit gesture events
    // (scale is relative to the start of the pinch). On iOS the same pinch
    // also fires touch events, which already zoom (below).
    let lastScale = 1
    const handleGestureStart = (e: Event) => {
      if (fingersDownRef.current > 0) return
      e.preventDefault()
      lastScale = 1
    }
    const handleGestureChange = (e: Event) => {
      if (fingersDownRef.current > 0) return
      e.preventDefault()
      const gesture = e as Event & { scale: number; clientX: number; clientY: number }
      if (!(gesture.scale > 0)) return
      const point = pointAt(gesture)
      follow(point, point, gesture.scale / lastScale)
      lastScale = gesture.scale
    }

    container.addEventListener('wheel', handleWheel, { passive: false })
    container.addEventListener('gesturestart', handleGestureStart, { passive: false })
    container.addEventListener('gesturechange', handleGestureChange, { passive: false })
    return () => {
      container.removeEventListener('wheel', handleWheel)
      container.removeEventListener('gesturestart', handleGestureStart)
      container.removeEventListener('gesturechange', handleGestureChange)
    }
  }, [follow, pointAt])

  // Touch: drag and pinch to move and zoom, double-tap to zoom in and back
  // out, press and hold to see the original.
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // The fingers on the photo (not on a look's handles, or on a slider at the
    // same time): their middle, from the middle of the photo's space, and how
    // far apart they are (0 for one finger).
    const fingers = (e: TouchEvent) => {
      const inSpace = [...e.touches].filter(({ target }) => container.contains(target as Node))
      fingersDownRef.current = inSpace.length
      const touches = inSpace.filter(({ target }) => !(target as Element).closest('.mask-overlay'))
      if (touches.length === 0) return null
      const [a, b = a] = touches
      return {
        count: touches.length,
        ...pointAt({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }),
        spread: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      }
    }
    type Fingers = NonNullable<ReturnType<typeof fingers>>

    let last: Fingers | null = null
    // One finger that hasn't moved yet: can still be a tap or a long press.
    let still: (Fingers & { at: number }) | null = null
    let lastTap: (Point & { at: number }) | null = null
    let holdTimer: ReturnType<typeof setTimeout>
    const showOriginal = (show: boolean) => {
      const store = useEditorStore.getState()
      if (store.showBeforeAfter !== show) store.setShowBeforeAfter(show)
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
        follow(last, now, last.spread && now.spread ? now.spread / last.spread : 1, 1)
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
        else follow(tap, tap, DOUBLE_TAP_ZOOM, 1)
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
  }, [setView, follow, pointAt])

  // Zoom commands for the native Mac app's View menu (⌘+ / ⌘− / ⌘0).
  useEffect(() => {
    window.__rawEditorZoom = (action) => {
      if (action === 'fit') setView(1, 0, 0)
      else follow(MIDDLE, MIDDLE, action === 'in' ? 1.25 : 0.8)
    }
    return () => { delete window.__rawEditorZoom }
  }, [setView, follow])

  // Mouse: drag to move a zoomed photo, hold the button down for before/after.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    let last: Point | null = null // while the button is down
    let moving = false
    let holdTimer: ReturnType<typeof setTimeout>

    // Left button only: a right-click or Control-click opens the settings menu.
    const handleDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey) return
      last = pointAt(e)
      moving = false
      // On a zoomed photo it may be the start of a drag: wait a little longer.
      holdTimer = setTimeout(() => {
        useEditorStore.getState().setShowBeforeAfter(true)
      }, useEditorStore.getState().zoom > 1 ? 500 : 300)
    }

    const handleUp = () => {
      if (!last) return
      last = null
      clearTimeout(holdTimer)
      useEditorStore.getState().setShowBeforeAfter(false)
    }

    const handleMove = (e: MouseEvent) => {
      if (!last) return
      // Let go where the page couldn't see it. (`which` is 1 for every move of a
      // drag; `buttons` only if macOS counts the button as pressed.)
      if (!(e.buttons & 1) && e.which !== 1) { handleUp(); return }
      const now = pointAt(e)
      if (useEditorStore.getState().zoom > 1) {
        if (!moving && near(last, now, 3)) return
        moving = true
        clearTimeout(holdTimer)
        follow(last, now)
      }
      last = now
    }

    // On the window: a drag goes on outside the photo.
    canvas.addEventListener('mousedown', handleDown)
    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
    return () => {
      clearTimeout(holdTimer)
      canvas.removeEventListener('mousedown', handleDown)
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
  }, [follow, pointAt])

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
        className={zoom > 1 ? 'canvas-movable' : undefined}
        style={{
          maxWidth: '100%',
          maxHeight: '100%',
          objectFit: 'contain',
          transform: `scale(${zoom}) translate(${panX * 100}%, ${panY * 100}%)`,
          transformOrigin: 'center',
          imageRendering: zoom > 2 ? 'pixelated' : 'auto',
        }}
      />
      <MaskOverlay containerRef={containerRef} />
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

