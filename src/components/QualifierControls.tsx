import { useEffect, useState, type CSSProperties } from 'react'
import type { Qualifier } from '../state/types'
import { peekSelection, useQualifierStore, type QualifierLayer } from '../state/qualifier-store'
import { startUndoStep } from '../state/editor-store'
import { sliderBarOf } from '../utils/slider-bar'
import { Slider } from './AdjustmentPanel'

const RAINBOW = 'linear-gradient(to right, #e55, #ee5 16.7%, #5e5 33.3%, #5ee 50%, #55e 66.7%, #e5e 83.3%, #e55)'

export function Eyedropper() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 7l4 4M15 9l-9 9-3 3 1-4 9-9M12 6l2-2a2.8 2.8 0 0 1 4 0l2 2a2.8 2.8 0 0 1 0 4l-2 2z" />
    </svg>
  )
}

/** Two thumbs on one bar. With `wraps`, the range may go past the end and on from the start. */
function Range({ label, from, to, max, unit, bar, wraps, onChange }: {
  label: string
  from: number
  to: number
  max: number
  unit: string
  bar: string
  wraps?: boolean
  onChange: (from: number, to: number) => void
}) {
  const at = (v: number) => `${(v / max) * 100}%`
  const clear = 'transparent'
  const dim = 'rgba(0, 0, 0, 0.72)'
  // What's outside the range is dimmed.
  const shade = from <= to
    ? `${dim} ${at(from)}, ${clear} ${at(from)} ${at(to)}, ${dim} ${at(to)}`
    : `${clear} ${at(to)}, ${dim} ${at(to)} ${at(from)}, ${clear} ${at(from)}`
  return (
    <div className="slider-row">
      <div className="slider-header">
        <span className="slider-label">{label}</span>
        <span className="slider-value">{from}{unit} – {to}{unit}</span>
      </div>
      <div className="range-two" style={{ '--range-bar': `linear-gradient(to right, ${shade}), ${bar}` } as CSSProperties}>
        <input type="range" className="slider-input" style={sliderBarOf('transparent, transparent')}
          min={0} max={max} value={from} aria-label={`${label} from`}
          onChange={(e) => { const v = +e.target.value; onChange(wraps ? v : Math.min(v, to), to) }} />
        <input type="range" className="slider-input" style={sliderBarOf('transparent, transparent')}
          min={0} max={max} value={to} aria-label={`${label} to`}
          onChange={(e) => { const v = +e.target.value; onChange(from, wraps ? v : Math.max(v, from)) }} />
      </div>
    </div>
  )
}

/** Picks a color in the photo, refines what's selected, and changes only that. */
export function QualifierControls({ layer, value: q, onChange, onBack }: {
  layer: QualifierLayer
  value: Qualifier | null
  onChange: (q: Qualifier | null) => void
  /** Back to the eight colors, which a phone hides meanwhile. */
  onBack: () => void
}) {
  const picking = useQualifierStore((s) => (s.picking?.layer === layer ? s.picking : null))
  const showing = useQualifierStore((s) => s.showing === layer)
  // On a phone the refining is folded away, so that the changes fit on screen.
  const [refine, setRefine] = useState(() => window.innerWidth >= 768)

  // Closed: put its tools away.
  useEffect(() => () => {
    const s = useQualifierStore.getState()
    if (s.picking?.layer === layer) useQualifierStore.setState({ picking: null })
    if (s.showing === layer) useQualifierStore.setState({ showing: null })
  }, [layer])

  const pick = (add: boolean) =>
    useQualifierStore.setState({ picking: picking?.add === add ? null : { layer, add } })

  const full = !!q && q.hueWidth >= 360
  const hueFrom = !q || full ? 0 : Math.round(q.hue - q.hueWidth / 2 + 360) % 360
  const hueTo = !q || full ? 360 : Math.round(q.hue + q.hueWidth / 2 + 360) % 360
  const setHue = (from: number, to: number) => {
    if (!q) return
    const width = from === 0 && to === 360 ? 360 : (to - from + 360) % 360
    // One thumb dragged past the other would select everything else: stop there.
    if (width === 0 || Math.abs(width - q.hueWidth) > 180) return
    onChange({ ...q, hue: (from + width / 2) % 360, hueWidth: width })
  }

  return (
    <div className="qualifier">
      <div className="qualifier-tools">
        <button className="ctx-btn qualifier-back" aria-label="Back to the colors" onClick={onBack}>‹</button>
        <button className={`ctx-btn${picking && !picking.add ? ' active' : ''}`} aria-pressed={!!picking && !picking.add} onClick={() => pick(false)}>
          <Eyedropper /> Pick
        </button>
        {q && <>
          <button className={`ctx-btn${picking?.add ? ' active' : ''}`} aria-pressed={!!picking?.add} onClick={() => pick(true)}
            title="Add another color to the selection">
            + Add
          </button>
          <button className={`ctx-btn${showing ? ' active' : ''}`} aria-pressed={showing}
            title="Show what’s selected in color, and the rest in dark gray"
            onClick={() => useQualifierStore.setState({ showing: showing ? null : layer })}>
            Show
          </button>
          <button className="ctx-btn" title="Remove the qualifier" onClick={() => {
            startUndoStep()
            useQualifierStore.setState({ picking: null, showing: null })
            onChange(null)
          }}>
            Remove
          </button>
        </>}
      </div>
      {(picking || !q) && (
        <p className="qualifier-hint">
          {!picking ? 'Pick a color in the photo to change only that color.'
            : picking.add ? 'Click another color in the photo, or drag across several.'
              : 'Click a color in the photo, or drag across its shades.'}
        </p>
      )}
      {q && <>
        <Slider label="Hue" value={q.hueShift} min={-180} max={180} onChange={(v) => onChange({ ...q, hueShift: v })} />
        <Slider label="Saturation" value={q.satShift} min={-100} max={100} onChange={(v) => onChange({ ...q, satShift: v })} />
        <Slider label="Luminance" value={q.lumShift} min={-100} max={100} onChange={(v) => onChange({ ...q, lumShift: v })} />
        <button className="mask-section-toggle" aria-expanded={refine} onClick={() => setRefine(!refine)}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style={{ transform: refine ? 'rotate(90deg)' : undefined }}>
            <path d="M8 5l8 7-8 7z" />
          </svg>
          <span className="section-title">Refine selection</span>
        </button>
        {refine && (
          <div className="qualifier-refine" onPointerDown={() => peekSelection(layer)}>
            <Range label="Hue range" from={hueFrom} to={hueTo} max={360} unit="°" bar={RAINBOW} wraps onChange={setHue} />
            <Range label="Saturation range" from={q.satMin} to={q.satMax} max={100} unit="%"
              bar={`linear-gradient(to right, #888, hsl(${q.hue} 90% 50%))`}
              onChange={(satMin, satMax) => onChange({ ...q, satMin, satMax })} />
            <Range label="Brightness range" from={q.lumMin} to={q.lumMax} max={100} unit="%"
              bar="linear-gradient(to right, #111, #eee)"
              onChange={(lumMin, lumMax) => onChange({ ...q, lumMin, lumMax })} />
            <Slider label="Softness" value={q.softness} min={0} max={100} onChange={(v) => onChange({ ...q, softness: v })} />
          </div>
        )}
      </>}
    </div>
  )
}
