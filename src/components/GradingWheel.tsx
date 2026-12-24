import { useRef, useState } from 'react'
import type { GlobalAdjustments } from '../state/types'
import type { LayerAdjustOnChange } from './AdjustmentPanel'
import { sliderBar, sliderBarOf } from '../utils/slider-bar'

// Places on the wheel are measured from its center, with the rim at 100. A
// dot's direction is its hue (red at the top, clockwise), and its distance the
// amount: 0 up to NEUTRAL, 100 at FULL.
const NEUTRAL = 18
const FULL = 92
// In px on the screen: how near a dot a finger picks it up, and how far the
// finger then moves before it's a drag and not a tap.
const REACH = 24
const SLOP = 3
const DOUBLE_TAP_MS = 350

interface Point { x: number; y: number }

// `rest` is where a dot without any color waits. They're side by side around
// the center, so that all three can be seen and picked up.
const RANGES = [
  { label: 'Shadows', hue: 'shadowsHue', amount: 'shadowsSat', rest: { x: -14, y: 8 } },
  { label: 'Midtones', hue: 'midtonesHue', amount: 'midtonesSat', rest: { x: 0, y: -16 } },
  { label: 'Highlights', hue: 'highlightsHue', amount: 'highlightsSat', rest: { x: 14, y: 8 } },
] as const
type Range = typeof RANGES[number]

/** Where on the wheel a color is. */
function placeOf(hue: number, amount: number): Point {
  const angle = (hue * Math.PI) / 180
  const distance = NEUTRAL + (amount / 100) * (FULL - NEUTRAL)
  return { x: Math.sin(angle) * distance, y: -Math.cos(angle) * distance }
}

/** The color at a place on the wheel. */
function colorAt({ x, y }: Point) {
  const amount = ((Math.hypot(x, y) - NEUTRAL) / (FULL - NEUTRAL)) * 100
  return {
    hue: (Math.round((Math.atan2(x, -y) * 180) / Math.PI) + 360) % 360,
    amount: Math.round(Math.max(0, Math.min(100, amount))),
  }
}

const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** A range's dot: dark, gray or white, with its letter. */
function Mark({ range, className = '', at }: { range: Range; className?: string; at?: Point }) {
  return (
    <span
      className={`grading-mark grading-mark--${range.label.toLowerCase()}${className}`}
      style={at && { left: `${50 + at.x / 2}%`, top: `${50 + at.y / 2}%` }}
      aria-hidden
    >
      {range.label[0]}
    </span>
  )
}

export function HueAndAmount({ hue, amount, onHue, onAmount }: {
  hue: number
  amount: number
  onHue: (hue: number) => void
  onAmount: (amount: number) => void
}) {
  return (
    <div className="color-wheel-sliders">
      <div className="slider-row">
        <div className="slider-header">
          <span className="slider-label">Hue</span>
          <span className="slider-value">{hue}°</span>
        </div>
        <input
          type="range" min={0} max={360} step={1}
          value={hue}
          onChange={(e) => onHue(parseInt(e.target.value))}
          className="slider-input"
          style={sliderBarOf([0, 60, 120, 180, 240, 300, 360].map((h) => `hsl(${h}, 80%, 55%)`).join(', '))}
        />
      </div>
      <div className="slider-row">
        <div className="slider-header">
          <span className="slider-label">Amount</span>
          <span className="slider-value">{amount}</span>
        </div>
        <input
          type="range" min={0} max={100} step={1}
          value={amount}
          onChange={(e) => onAmount(parseInt(e.target.value))}
          className="slider-input"
          style={sliderBar(amount, 0, 100)}
        />
      </div>
    </div>
  )
}

/**
 * Color grading on a phone: one wheel with a dot for the shadows, the midtones
 * and the highlights. Pulling a dot out sets its color and amount in one go,
 * and the sliders for the dot moved last are next to the wheel.
 */
export function GradingWheel({ adjustments, onChange }: {
  adjustments: GlobalAdjustments
  onChange: LayerAdjustOnChange
}) {
  const [selected, setSelected] = useState(0)
  // A dragged dot is drawn where the finger takes it, also near the center.
  const [dragged, setDragged] = useState<Point | null>(null)
  const drag = useRef<{ id: number; start: Point; offset: Point; moving: boolean } | null>(null)
  const lastTap = useRef({ dot: -1, at: 0 })

  const range = RANGES[selected]
  const spot = (r: Range) =>
    adjustments[r.amount] > 0 ? placeOf(adjustments[r.hue], adjustments[r.amount]) : r.rest

  /** Where a finger is on the wheel, and how many units a px is. */
  const locate = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect()
    const unit = 200 / box.width
    return { x: (e.clientX - box.left) * unit - 100, y: (e.clientY - box.top) * unit - 100, unit }
  }

  const moveTo = (to: Range, point: Point) => {
    const inside = Math.min(1, FULL / Math.hypot(point.x, point.y))
    setDragged({ x: point.x * inside, y: point.y * inside })
    const color = colorAt(point)
    if (color.amount > 0) onChange(to.hue, color.hue)
    onChange(to.amount, color.amount)
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (drag.current || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const finger = locate(e)
    // The nearest dot, or the selected one if it's about as near.
    const distances = RANGES.map((r, i) => apart(finger, spot(r)) - (i === selected ? 6 : 0))
    const nearest = distances.indexOf(Math.min(...distances))
    if (distances[nearest] <= REACH * finger.unit) {
      setSelected(nearest)
      drag.current = { id: e.pointerId, start: finger, offset: { x: 0, y: 0 }, moving: false }
    } else {
      // Away from the dots: the selected one comes to the finger.
      drag.current = { id: e.pointerId, start: finger, offset: { x: 0, y: 0 }, moving: true }
      moveTo(range, finger)
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    const finger = locate(e)
    if (!d.moving) {
      const slop = (SLOP * finger.unit) / apart(finger, d.start)
      if (slop > 1) return
      // From here on the dot moves along with the finger, without jumping to it.
      const dot = spot(range)
      d.offset = {
        x: dot.x - d.start.x - (finger.x - d.start.x) * slop,
        y: dot.y - d.start.y - (finger.y - d.start.y) * slop,
      }
      d.moving = true
    }
    moveTo(range, { x: finger.x + d.offset.x, y: finger.y + d.offset.y })
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    drag.current = null
    setDragged(null)
    if (d.moving || e.type === 'pointercancel') return
    // A tap on a dot selects it; a second one takes its color away.
    const again = lastTap.current.dot === selected && e.timeStamp - lastTap.current.at < DOUBLE_TAP_MS
    lastTap.current = { dot: again ? -1 : selected, at: e.timeStamp }
    if (again) onChange(range.amount, 0)
  }

  return (
    <div className="grading">
      <div className="grading-side">
        <div className="grading-ranges">
          {RANGES.map((r, i) => (
            <button
              key={r.label}
              className={`grading-range ${i === selected ? 'active' : ''}`}
              aria-pressed={i === selected}
              onClick={() => setSelected(i)}
            >
              <Mark range={r} />
              {r.label}
            </button>
          ))}
        </div>
        <HueAndAmount
          hue={adjustments[range.hue]}
          amount={adjustments[range.amount]}
          onHue={(v) => onChange(range.hue, v)}
          onAmount={(v) => onChange(range.amount, v)}
        />
      </div>
      <div
        className="grading-wheel"
        role="img"
        aria-label="Color wheel: pull a dot toward a color to tint the shadows, midtones or highlights"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {/* The selected hue's direction, which Amount moves the dot along */}
        <span className="grading-spoke" style={{ rotate: `${adjustments[range.hue] - 90}deg` }} />
        {RANGES.map((r, i) => {
          const held = i === selected && dragged
          const state = (adjustments[r.amount] === 0 && !held ? ' at-rest' : '') + (i === selected ? ' selected' : '') + (held ? ' held' : '')
          return <Mark key={r.label} range={r} className={state} at={held || spot(r)} />
        })}
      </div>
    </div>
  )
}
