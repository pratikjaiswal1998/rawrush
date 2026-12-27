import { useState, type ReactNode } from 'react'
import { useEditorStore } from '../state/editor-store'
import type { AdjustmentTab, GlobalAdjustments } from '../state/types'
import { sliderBar } from '../utils/slider-bar'
import { SidebarSection } from './SidebarSection'
import { Eyedropper, QualifierControls } from './QualifierControls'
import type { QualifierLayer } from '../state/qualifier-store'

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

// Generic layer-change handler — the same signature works for global
// adjustments (wired to the store) and mask adjustments (wired to a mask id).
export type LayerAdjustOnChange = <K extends keyof GlobalAdjustments>(
  key: K,
  value: GlobalAdjustments[K],
) => void

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (value: number) => void
}

export function Slider({ label, value, min, max, step = 1, unit, onChange }: SliderProps) {
  const display = unit ? `${Math.round(value * 10) / 10}${unit}` : Math.round(value * 10) / 10

  return (
    <div className="slider-row">
      <div className="slider-header">
        <span className="slider-label">{label}</span>
        <span className="slider-value">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onDoubleClick={() => onChange(0)}
        className="slider-input"
        style={sliderBar(value, min, max)}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Section components — source-agnostic. Pass any `adjustments` + `onChange`
// and they render the same controls. Used by AdjustmentPanel (global) and
// MaskPanel (per-mask).
// ---------------------------------------------------------------------------

interface SectionProps {
  adjustments: GlobalAdjustments
  onChange: LayerAdjustOnChange
}

export function LightSliders({ adjustments, onChange }: SectionProps) {
  return (
    <>
      <Slider label="Exposure"   value={adjustments.exposure}   min={-5}   max={5}   step={0.05} onChange={(v) => onChange('exposure',   v)} />
      <Slider label="Contrast"   value={adjustments.contrast}   min={-100} max={100}             onChange={(v) => onChange('contrast',   v)} />
      <Slider label="Highlights" value={adjustments.highlights} min={-100} max={100}             onChange={(v) => onChange('highlights', v)} />
      <Slider label="Shadows"    value={adjustments.shadows}    min={-100} max={100}             onChange={(v) => onChange('shadows',    v)} />
      <Slider label="Whites"     value={adjustments.whites}     min={-100} max={100}             onChange={(v) => onChange('whites',     v)} />
      <Slider label="Blacks"     value={adjustments.blacks}     min={-100} max={100}             onChange={(v) => onChange('blacks',     v)} />
    </>
  )
}

export function ColorSliders({ adjustments, onChange }: SectionProps) {
  return (
    <>
      <Slider label="Temperature" value={adjustments.temperature} min={-100} max={100} onChange={(v) => onChange('temperature', v)} />
      <Slider label="Tint"        value={adjustments.tint}        min={-100} max={100} onChange={(v) => onChange('tint',        v)} />
      <Slider label="Vibrance"    value={adjustments.vibrance}    min={-100} max={100} onChange={(v) => onChange('vibrance',    v)} />
      <Slider label="Saturation"  value={adjustments.saturation}  min={-100} max={100} onChange={(v) => onChange('saturation',  v)} />
    </>
  )
}

const HSL_CHANNELS = [
  { name: 'Red',     color: '#e74c3c', hue: 0 },
  { name: 'Orange',  color: '#e67e22', hue: 30 },
  { name: 'Yellow',  color: '#f1c40f', hue: 60 },
  { name: 'Green',   color: '#2ecc71', hue: 120 },
  { name: 'Aqua',    color: '#1abc9c', hue: 180 },
  { name: 'Blue',    color: '#3498db', hue: 240 },
  { name: 'Purple',  color: '#9b59b6', hue: 270 },
  { name: 'Magenta', color: '#e84393', hue: 330 },
]

function HueReferenceBar({ baseHue }: { baseHue: number }) {
  // Build a gradient centered on the base hue, spanning -180 to +180 shift.
  const stops: string[] = []
  const numStops = 13
  for (let i = 0; i <= numStops; i++) {
    const t = i / numStops
    const hue = (baseHue - 180 + t * 360 + 360) % 360
    stops.push(`hsl(${hue}, 80%, 55%) ${(t * 100).toFixed(1)}%`)
  }
  const gradient = `linear-gradient(to right, ${stops.join(', ')})`

  return (
    <div className="hue-reference-bar">
      <div className="hue-reference-gradient" style={{ background: gradient }} />
      <div className="hue-reference-center" />
    </div>
  )
}

export function HslSliders({ adjustments, onChange, layer }: SectionProps & { layer: QualifierLayer }) {
  const [activeChannel, setActiveChannel] = useState(0)
  const [qualifying, setQualifying] = useState(false)
  const q = adjustments.qualifier
  const ch = HSL_CHANNELS[activeChannel]

  const channelSliders = (
    <>
      <h4 className="section-title">{ch.name}</h4>
      <HueReferenceBar baseHue={ch.hue} />
      <Slider
        label="Hue"
        value={adjustments.hslHue[activeChannel]}
        min={-180}
        max={180}
        onChange={(v) => {
          const arr = [...adjustments.hslHue]
          arr[activeChannel] = v
          onChange('hslHue', arr)
        }}
      />
      <Slider
        label="Saturation"
        value={adjustments.hslSaturation[activeChannel]}
        min={-100}
        max={100}
        onChange={(v) => {
          const arr = [...adjustments.hslSaturation]
          arr[activeChannel] = v
          onChange('hslSaturation', arr)
        }}
      />
      <Slider
        label="Luminance"
        value={adjustments.hslLuminance[activeChannel]}
        min={-100}
        max={100}
        onChange={(v) => {
          const arr = [...adjustments.hslLuminance]
          arr[activeChannel] = v
          onChange('hslLuminance', arr)
        }}
      />
    </>
  )

  return (
    <>
      <div className={`hsl-color-selector${qualifying ? ' hsl-color-selector--qualifying' : ''}`}>
        {HSL_CHANNELS.map((c, i) => {
          const hasEdits =
            adjustments.hslHue[i] !== 0 ||
            adjustments.hslSaturation[i] !== 0 ||
            adjustments.hslLuminance[i] !== 0
          return (
            <button
              key={c.name}
              className={`hsl-color-btn ${!qualifying && activeChannel === i ? 'active' : ''}`}
              onClick={() => { setActiveChannel(i); setQualifying(false) }}
              title={c.name}
            >
              <span className="hsl-color-dot" style={{ background: c.color }} />
              <span className="hsl-color-name">{c.name}</span>
              {hasEdits && <span className="hsl-color-edited" />}
            </button>
          )
        })}
        <button
          className={`hsl-color-btn hsl-color-btn--qualifier ${qualifying ? 'active' : ''}`}
          onClick={() => setQualifying(true)}
          title="Pick a color in the photo and change only that"
        >
          <Eyedropper />
          <span className="hsl-color-name">Qualifier</span>
          {q && <span className="hsl-color-edited" />}
        </button>
      </div>
      {qualifying
        ? <QualifierControls key={layer} layer={layer} value={q} onChange={(v) => onChange('qualifier', v)} onBack={() => setQualifying(false)} />
        : channelSliders}
    </>
  )
}

// ---------------------------------------------------------------------------
// Global adjustment panel (default export) — wires the sections to the store
// and switches between them via the active tab.
// ---------------------------------------------------------------------------

export function AdjustmentPanel({ showAll = false }: { showAll?: boolean }) {
  const adjustments = useEditorStore((s) => s.adjustments)
  const setAdjustment = useEditorStore((s) => s.setAdjustment)
  const activeTab = useEditorStore((s) => s.activeTab)

  if (!showAll && (activeTab === 'recent' || activeTab === 'masks' || activeTab === 'export' || activeTab === 'grading')) return null

  // The sidebar has all three, each under its title; the bottom panel has the
  // active tab's.
  const section = (tab: AdjustmentTab, title: string, sliders: ReactNode) => {
    const content = <div className="adjustment-section">{sliders}</div>
    if (showAll) return <SidebarSection tab={tab} title={title}>{content}</SidebarSection>
    return activeTab === tab && content
  }

  return (
    <div className="adjustment-panel">
      {section('light', 'Light', <>
        <LightSliders adjustments={adjustments} onChange={setAdjustment} />
        <Slider label="Sharpness" value={adjustments.sharpness} min={0} max={100} onChange={(v) => setAdjustment('sharpness', v)} />
      </>)}
      {section('color', 'Color', <ColorSliders adjustments={adjustments} onChange={setAdjustment} />)}
      {section('hsl', 'HSL', <HslSliders adjustments={adjustments} onChange={setAdjustment} layer="photo" />)}
    </div>
  )
}
