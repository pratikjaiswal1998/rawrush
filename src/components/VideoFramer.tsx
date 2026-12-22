import { useEffect, useRef } from 'react'
import { clampFraming, placePhoto, zoomAt, type Framing, type Size } from '../utils/video-framing'

interface Props {
  src: string | null
  /** The photo's and the video's size; only their shapes matter here. */
  photo: Size
  frame: Size
  framing: Framing
  blurBackground: boolean
  disabled: boolean
  onChange: (framing: Framing) => void
}

interface GestureEvent extends UIEvent { scale: number; clientX: number; clientY: number }

/**
 * The video's frame with the photo in it: drag to move the photo, pinch to
 * resize it, with fingers or on a trackpad.
 */
export function VideoFramer(props: Props) {
  const { src, photo, frame, framing, blurBackground, disabled } = props
  const boxRef = useRef<HTMLDivElement>(null)
  // The listeners below live as long as the element: they read the latest props here.
  const latest = useRef(props)
  useEffect(() => { latest.current = props })

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    // Several events can come between two renders, so keep the newest framing.
    let current = latest.current.framing
    const change = (next: Framing) => {
      const p = latest.current
      if (p.disabled) return
      current = clampFraming(p.frame, p.photo, next)
      p.onChange(current)
    }
    const begin = () => { current = latest.current.framing }
    /** A point as fractions of the frame, from its center. */
    const at = (e: { clientX: number; clientY: number }) => {
      const r = box.getBoundingClientRect()
      return { x: (e.clientX - r.left) / r.width - 0.5, y: (e.clientY - r.top) / r.height - 0.5 }
    }

    // Fingers and the mouse: one drags, two pinch (and drag).
    const down = new Map<number, { x: number; y: number }>()
    const middle = () => {
      const p = [...down.values()]
      return { x: p.reduce((s, q) => s + q.x, 0) / p.length, y: p.reduce((s, q) => s + q.y, 0) / p.length }
    }
    const spread = () => {
      const [a, b] = [...down.values()]
      const r = box.getBoundingClientRect()
      return b ? Math.hypot((a.x - b.x) * r.width, (a.y - b.y) * r.height) : 0
    }
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || down.size >= 2) return
      e.preventDefault()
      box.setPointerCapture(e.pointerId)
      if (down.size === 0) begin()
      down.set(e.pointerId, at(e))
    }
    const onMove = (e: PointerEvent) => {
      if (!down.has(e.pointerId)) return
      const m0 = middle()
      const d0 = spread()
      down.set(e.pointerId, at(e))
      const m1 = middle()
      const d1 = spread()
      const zoomed = d0 > 0 && d1 > 0 ? zoomAt(current, d1 / d0, m0.x, m0.y) : current
      change({ ...zoomed, x: zoomed.x + m1.x - m0.x, y: zoomed.y + m1.y - m0.y })
    }
    const onUp = (e: PointerEvent) => { down.delete(e.pointerId) }

    // Trackpad: a pinch is a ctrl + wheel event in Chromium and Firefox, and a
    // gesture event in WebKit (the Mac app). iPhones send gesture events for
    // two fingers as well, already handled above.
    let lastScale = 1
    const onGestureStart = (e: Event) => { e.preventDefault(); lastScale = 1; begin() }
    const onGestureChange = (e: Event) => {
      e.preventDefault()
      if (down.size > 0) return
      const g = e as GestureEvent
      const p = at(g)
      change(zoomAt(current, g.scale / lastScale, p.x, p.y))
      lastScale = g.scale
    }
    const onWheel = (e: WheelEvent) => {
      begin()
      if (e.ctrlKey) {
        e.preventDefault()
        const p = at(e)
        change(zoomAt(current, Math.exp(-e.deltaY * 0.01), p.x, p.y))
        return
      }
      // Two fingers move an enlarged photo; otherwise they scroll the panel.
      if (current.zoom <= 1.001) return
      e.preventDefault()
      const r = box.getBoundingClientRect()
      change({ ...current, x: current.x - e.deltaX / r.width, y: current.y - e.deltaY / r.height })
    }

    box.addEventListener('pointerdown', onDown)
    box.addEventListener('pointermove', onMove)
    box.addEventListener('pointerup', onUp)
    box.addEventListener('pointercancel', onUp)
    box.addEventListener('gesturestart', onGestureStart, { passive: false })
    box.addEventListener('gesturechange', onGestureChange, { passive: false })
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      box.removeEventListener('pointerdown', onDown)
      box.removeEventListener('pointermove', onMove)
      box.removeEventListener('pointerup', onUp)
      box.removeEventListener('pointercancel', onUp)
      box.removeEventListener('gesturestart', onGestureStart)
      box.removeEventListener('gesturechange', onGestureChange)
      box.removeEventListener('wheel', onWheel)
    }
  }, [])

  const rect = placePhoto({ w: 100, h: (100 * frame.h) / frame.w }, photo, framing)
  const percentOfHeight = (v: number) => `${(v * frame.w) / frame.h}%`
  return (
    <div
      ref={boxRef}
      className={`video-framer${disabled ? ' video-framer--disabled' : ''}`}
      style={{ aspectRatio: `${frame.w} / ${frame.h}`, ['--shape' as string]: frame.w / frame.h }}
      role="img"
      aria-label="Video preview: drag to move the photo, pinch to resize it"
    >
      {src && blurBackground && <img className="video-framer-background" src={src} alt="" draggable={false} />}
      {src && (
        <img
          className="video-framer-photo"
          src={src}
          alt=""
          draggable={false}
          style={{ left: `${rect.x}%`, top: percentOfHeight(rect.y), width: `${rect.w}%`, height: percentOfHeight(rect.h) }}
        />
      )}
    </div>
  )
}
