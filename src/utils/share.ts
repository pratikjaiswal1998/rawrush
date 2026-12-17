import { getPipeline } from '../components/Canvas'
import { encodeHdrJpeg } from '../raw/native-decode'
import { useEditorStore } from '../state/editor-store'
import { useHdrStore } from '../state/hdr-store'
import { canvasToBlob } from './file-io'

/** The Mac app can show the macOS share menu (AirDrop, Messages, Mail…). */
export const canShare = (): boolean => !!window.__rawRushApp?.share

/**
 * Shares the photo with its edits through the Mac app's share menu, which
 * opens under `anchor` (the Share button). It's a full-size JPEG, with an HDR
 * gain map when the photo on screen is HDR (like the HDR export).
 */
export async function sharePhoto(anchor: DOMRect): Promise<void> {
  const pipeline = getPipeline()
  const { originalImage, adjustments, masks, rotation, fileName } = useEditorStore.getState()
  if (!pipeline || !originalImage) throw new Error('No photo is open.')
  const looks = masks.filter((m) => m.enabled).map((m) => m.adjustments)
  const hdr = useHdrStore.getState().decoded
  let jpeg: Blob
  if (hdr && window.__rawRushApp?.hdrExport && pipeline.renderFullResHdr) {
    const render = await pipeline.renderFullResHdr(adjustments, looks, rotation)
    jpeg = await encodeHdrJpeg(render.data, render.width, render.height, 0.92)
  } else {
    const canvas = await pipeline.renderFullRes(adjustments, looks, rotation, { hdr, display: false, headroom: 1 })
    jpeg = await canvasToBlob(canvas, 'jpeg', 92)
  }
  const query = new URLSearchParams({
    name: `${fileName ? fileName.replace(/\.[^.]+$/, '') : 'Photo'}.jpg`,
    x: String(anchor.left),
    y: String(anchor.top),
    w: String(anchor.width),
    h: String(anchor.height),
  })
  // An ArrayBuffer body: a Blob one reaches the app empty.
  const res = await fetch(`/__share?${query}`, { method: 'POST', body: await jpeg.arrayBuffer() })
  if (!res.ok) throw new Error((await res.text()) || `the app answered ${res.status}`)
}
