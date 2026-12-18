import { useEffect, useRef, useState } from 'react'
import { getPipeline } from './Canvas'
import { useEditorStore } from '../state/editor-store'
import { useHdrStore } from '../state/hdr-store'
import { HDR_BINS_PER_STOP, type HistogramData } from '../engine/renderer'

const WIDTH = 256
const HEIGHT = 80

export function Histogram() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const show = useEditorStore((s) => s.showHistogram)
  const adjustments = useEditorStore((s) => s.adjustments)
  const masks = useEditorStore((s) => s.masks)
  // HDR on or off changes what the picture holds: measure it again.
  const hdrDecoded = useHdrStore((s) => s.decoded)
  const [data, setData] = useState<HistogramData | null>(null)

  useEffect(() => {
    if (!show) return
    let stale = false
    const timer = setTimeout(() => {
      getPipeline()?.readHistogramData()
        .then((d) => { if (!stale) setData(d) })
        .catch(() => { /* keep the previous histogram */ })
    }, 300)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [show, adjustments, masks, hdrDecoded])

  useEffect(() => {
    if (!data || !canvasRef.current) return
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const w = canvas.width
    const h = canvas.height
    const bins = data.r.length
    const stops = data.hdrStops ?? 0
    // x of the left edge of a bin. In HDR the SDR range (bins 0–255) takes
    // the left part and each stop above SDR white a further slice.
    const x = (i: number) => (i / (bins - 1)) * w
    ctx.clearRect(0, 0, w, h)

    if (stops > 0) {
      // The HDR range: a faint band right of SDR white, a line at white, and
      // a tick with its stop count (+1 = twice SDR white) at each stop.
      const white = x(255)
      ctx.fillStyle = 'rgba(255,200,80,0.08)'
      ctx.fillRect(white, 0, w - white, h)
      ctx.font = '9px -apple-system, system-ui, sans-serif'
      ctx.textBaseline = 'top'
      for (let s = 0; s <= stops; s++) {
        const sx = Math.round(x(255 + s * HDR_BINS_PER_STOP)) + 0.5
        ctx.strokeStyle = s === 0 ? 'rgba(255,200,80,0.7)' : 'rgba(255,200,80,0.25)'
        ctx.beginPath()
        ctx.moveTo(sx, 0)
        ctx.lineTo(sx, h)
        ctx.stroke()
        if (s > 0) {
          ctx.fillStyle = 'rgba(255,200,80,0.8)'
          ctx.textAlign = s === stops ? 'right' : 'center'
          ctx.fillText(`+${s}`, s === stops ? w - 2 : sx, 2)
        }
      }
      ctx.fillStyle = 'rgba(255,200,80,0.8)'
      ctx.textAlign = 'right'
      ctx.fillText('SDR', white - 3, 2)
    }

    // Scale to the tallest bin, leaving out pure black and the last bin
    // (clipped pixels pile up there and would flatten everything else).
    let maxVal = 1
    for (let i = 1; i < bins - 2; i++) {
      if (data.r[i] > maxVal) maxVal = data.r[i]
      if (data.g[i] > maxVal) maxVal = data.g[i]
      if (data.b[i] > maxVal) maxVal = data.b[i]
    }

    const drawChannel = (channel: Uint32Array, color: string) => {
      ctx.beginPath()
      ctx.moveTo(0, h)
      for (let i = 0; i < bins; i++) {
        ctx.lineTo(x(i), h - Math.min(1, channel[i] / maxVal) * h)
      }
      ctx.lineTo(w, h)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill()
    }

    ctx.globalCompositeOperation = 'screen'
    drawChannel(data.r, 'rgba(255,60,60,0.5)')
    drawChannel(data.g, 'rgba(60,255,60,0.5)')
    drawChannel(data.b, 'rgba(60,60,255,0.5)')
    ctx.globalCompositeOperation = 'source-over'
  }, [data])

  if (!show) return null

  return (
    <div className="histogram">
      <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} />
    </div>
  )
}
