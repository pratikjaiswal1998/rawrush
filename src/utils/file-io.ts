import { renderToCanvas } from '../engine/color-space'
import type { SdrRender } from '../engine/renderer'
import { encodePhoto, hasNativeDecoder } from '../raw/native-decode'

// The <input> must stay reachable until the picker closes. A detached input
// that only its own onchange handler points to can be garbage-collected while
// the native file picker is open; WebKit (Safari, the Mac app) then drops the
// chosen file and `change` never fires, so the pick silently does nothing.
// Keep it in the DOM (invisible) and in a module variable until change/cancel.
let pendingInput: HTMLInputElement | null = null

export function triggerFileInput(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    // A cancelled pick in a browser without the `cancel` event leaves its
    // input behind: drop it (its promise was never going to settle anyway).
    pendingInput?.remove()
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.tabIndex = -1
    input.setAttribute('aria-hidden', 'true')
    input.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none'
    const finish = (file: File | null) => {
      input.remove()
      if (pendingInput === input) pendingInput = null
      resolve(file)
    }
    input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => finish(null), { once: true })
    document.body.appendChild(input)
    pendingInput = input
    input.click()
  })
}

export type ImageFormat = 'jpeg' | 'png' | 'webp'

/** WebKit (the apps, Safari) can't write WebP: asked for one, it gives a PNG. */
export const canWriteWebP: boolean = document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp')

const FORMAT_MIME: Record<ImageFormat, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

const FORMAT_EXT: Record<ImageFormat, string> = {
  jpeg: 'jpg',
  png: 'png',
  webp: 'webp',
}

/**
 * An image file of a render, at `quality` 10 to 100 (PNG ignores it: lossless).
 * The apps write it themselves, which keeps the photo's details (capture date,
 * camera, lens, location…); a browser's encoder drops them.
 */
export function encodeImage(render: SdrRender, format: ImageFormat, quality: number, details?: string): Promise<Blob> {
  if (hasNativeDecoder() && format !== 'webp') return encodePhoto(render, format, quality / 100, details)
  return new Promise((resolve, reject) => {
    renderToCanvas(render).toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error('Canvas encode failed')),
      FORMAT_MIME[format],
      format === 'png' ? undefined : quality / 100,
    )
  })
}

/**
 * Direct file download. No Web Share API — that dialog is hostile on Windows.
 * The browser's native "Save As" flow always wins for photo editors.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // Give the browser a moment to start the download before revoking the URL
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Encode + download a render as an image file.
 */
export async function exportImage(
  render: SdrRender,
  format: ImageFormat,
  quality: number,
  baseName = 'edited',
): Promise<void> {
  const blob = await encodeImage(render, format, quality)
  // The Mac app turns _v1 into the next free version in the folder.
  const filename = `${baseName}_v1.${FORMAT_EXT[format]}`
  downloadBlob(blob, filename)
}
