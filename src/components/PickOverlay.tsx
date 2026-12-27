import { useEffect, useRef, type RefObject } from 'react'
import { useEditorStore } from '../state/editor-store'
import { useHdrStore } from '../state/hdr-store'
import { layerAdjustments, layerIndex, peekSelection, useQualifierStore } from '../state/qualifier-store'
import { qualifierAt, qualifierWith } from '../engine/qualifier'
import type { LayerInput, Renderer } from '../engine/renderer'
import type { Qualifier } from '../state/types'

/** The average color around a point (0 to 1 across the picture). */
function colorAt({ data, width, height }: LayerInput, u: number, v: number): number[] {
  const cx = Math.min(width - 1, Math.floor(u * width))
  const cy = Math.min(height - 1, Math.floor(v * height))
  const sum = [0, 0, 0]
  let n = 0
  for (let y = Math.max(0, cy - 2); y <= Math.min(height - 1, cy + 2); y++) {
    for (let x = Math.max(0, cx - 2); x <= Math.min(width - 1, cx + 2); x++) {
      for (let k = 0; k < 3; k++) sum[k] += data[(y * width + x) * 4 + k]
      n++
    }
  }
  return sum.map((s) => s / n)
}

/** Over the photo while a qualifier's color is being picked: one press picks, a drag takes in more. */
export function PickOverlay({ canvasRef, renderer, redraw }: {
  canvasRef: RefObject<HTMLCanvasElement | null>
  renderer: () => Renderer | null
  redraw: () => void
}) {
  const picking = useQualifierStore((s) => s.picking)
  const press = useRef<{ points: [number, number][]; input: LayerInput | null; first: boolean } | null>(null)

  useEffect(() => {
    if (!picking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') useQualifierStore.setState({ picking: null })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picking])

  if (!picking) return null
  const { layer, add } = picking

  const point = (e: React.PointerEvent): [number, number] | null => {
    const box = canvasRef.current!.getBoundingClientRect()
    const u = (e.clientX - box.left) / box.width
    const v = (e.clientY - box.top) / box.height
    return u >= 0 && u < 1 && v >= 0 && v < 1 ? [u, v] : null
  }

  const take = (p: NonNullable<typeof press.current>) => {
    const adjustments = layerAdjustments(layer)
    if (!p.input || !p.points.length || !adjustments) return
    const old = adjustments.qualifier
    let q: Qualifier | null = old
    for (const [u, v] of p.points.splice(0)) {
      const color = colorAt(p.input, u, v)
      q = q && !p.first ? qualifierWith(q, color) : qualifierAt(color, q)
      p.first = false
    }
    if (q === old) return
    const store = useEditorStore.getState()
    if (layer === 'photo') store.setAdjustment('qualifier', q)
    else store.updateMaskAdjustment(layer, 'qualifier', q)
  }

  const down = (e: React.PointerEvent) => {
    const at = point(e)
    const index = layerIndex(layer)
    const from = renderer()
    if (e.button !== 0 || press.current || !at || index === null || !from) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = { points: [at], input: null as LayerInput | null, first: !add }
    press.current = p
    peekSelection(layer)
    const { adjustments, masks, rotation, fileName } = useEditorStore.getState()
    from.readLayerInput(adjustments, masks.filter((m) => m.enabled).map((m) => m.adjustments), index, rotation, useHdrStore.getState().decoded)
      .then((input) => {
        if (useEditorStore.getState().fileName !== fileName) return
        p.input = input
        take(p)
      })
      .catch((err) => console.error('Couldn’t read the color:', err))
      .finally(redraw)
  }

  const move = (e: React.PointerEvent) => {
    const at = press.current && point(e)
    if (!at) return
    press.current!.points.push(at)
    take(press.current!)
  }

  const up = () => {
    if (!press.current) return
    press.current = null
    useQualifierStore.setState({ picking: null })
  }

  return <div className="pick-overlay" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
    onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }} />
}
