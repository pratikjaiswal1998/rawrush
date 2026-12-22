import { useEditorStore } from '../state/editor-store'
import { canRenderHdr, photoJpeg } from './render-photo'

/** The Mac app can show the macOS share menu (AirDrop, Messages, Mail…). */
export const canShare = (): boolean => !!window.__rawRushApp?.share

/**
 * Shares the photo with its edits through the Mac app's share menu, which
 * opens under `anchor` (the Share button). It's a full-size JPEG, with an HDR
 * gain map when the photo on screen is HDR (like the HDR export).
 */
export async function sharePhoto(anchor: DOMRect): Promise<void> {
  const { fileName } = useEditorStore.getState()
  const jpeg = await photoJpeg(92, canRenderHdr() && !!window.__rawRushApp?.hdrExport)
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
