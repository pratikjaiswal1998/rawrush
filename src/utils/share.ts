import { create } from 'zustand'
import { getPipeline } from '../components/Canvas'
import { createRenderer } from '../engine/create-renderer'
import type { Renderer } from '../engine/renderer'
import type { Mask } from '../masks/types'
import { decodePhoto, exifOrientationToRotation } from '../raw/decode-photo'
import { encodeHdrJpeg, rememberAppFile } from '../raw/native-decode'
import { useEditorStore } from '../state/editor-store'
import { useHdrStore } from '../state/hdr-store'
import { likeKey, loadLikes, useLikesStore, type LikedPhoto } from '../state/likes-store'
import { DEFAULT_ADJUSTMENTS, type GlobalAdjustments } from '../state/types'
import { DEFAULT_MASK_ADJUSTMENTS } from '../masks/types'
import { encodeImage } from './file-io'
import { persistCurrentEdits } from './recent-edits'
import { getRecentFile } from './recent-files'

/** The apps can show the share menu (AirDrop, Messages, Mail…). */
export const canShare = (): boolean => !!window.__rawRushApp?.share

interface Edits { adjustments: GlobalAdjustments; masks: Mask[]; rotation: number }

/**
 * The renderer's photo with its edits: a full-size JPEG, with an HDR gain map
 * when the photo is HDR (like the HDR export). `details`: whose capture date,
 * camera… it keeps, if not the open photo's.
 */
async function toJpeg(renderer: Renderer, { adjustments, masks, rotation }: Edits, hdr: boolean, details?: string): Promise<Blob> {
  const looks = masks.filter((m) => m.enabled).map((m) => m.adjustments)
  if (hdr && window.__rawRushApp?.hdrExport && renderer.renderFullResHdr) {
    return encodeHdrJpeg(await renderer.renderFullResHdr(adjustments, looks, rotation), 0.92, details)
  }
  const render = await renderer.renderFullRes(adjustments, looks, rotation, { hdr, display: false, headroom: 1 })
  return encodeImage(render, 'jpeg', 92, details)
}

const jpegName = (fileName: string | null) => `${fileName ? fileName.replace(/\.[^.]+$/, '') : 'Photo'}.jpg`

async function send(query: Record<string, string | number>, jpeg?: Blob): Promise<void> {
  const params = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))
  // An ArrayBuffer body: a Blob one reaches the app empty.
  const res = await fetch(`/__share?${params}`, { method: 'POST', body: await jpeg?.arrayBuffer() })
  if (!res.ok) throw new Error((await res.text()) || `the app answered ${res.status}`)
}

const place = (r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height })

/** Shares the open photo with its edits: the app's share menu opens under `anchor` (the Share button). */
export async function sharePhoto(anchor: DOMRect): Promise<void> {
  const pipeline = getPipeline()
  const state = useEditorStore.getState()
  if (!pipeline || !state.originalImage) throw new Error('No photo is open.')
  const jpeg = await toJpeg(pipeline, state, useHdrStore.getState().decoded)
  await send({ name: jpegName(state.fileName), ...place(anchor) }, jpeg)
}

// ---- All liked photos at once

/** While the liked photos are prepared: how many are done. */
export const useShareProgress = create<{ progress: { done: number; total: number } | null; cancelled: boolean }>()(
  () => ({ progress: null, cancelled: false }))

export const cancelSharing = (): void => useShareProgress.setState({ cancelled: true })

/** Each Local Look's mask as pixels, as Canvas has them made for the open photo. */
function rasterize(worker: Worker, masks: Mask[], width: number, height: number): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<{ rasters: Uint8Array[] }>) => resolve(e.data.rasters)
    worker.onerror = (e) => reject(new Error(e.message || 'A Local Look couldn’t be drawn.'))
    worker.postMessage({ masks: masks.map((m) => ({ shape: m.shape, inverted: m.inverted })), width, height })
  })
}

/** Decodes a liked photo from where it is and applies its saved edits. */
async function likedJpeg(photo: LikedPhoto, renderer: Renderer, worker: Worker): Promise<Blob> {
  const url = photo.path && await window.webkit?.messageHandlers?.rawRushSaves?.postMessage({ op: 'likeFile', path: photo.path })
  if (typeof url !== 'string') throw new Error('not found')
  const res = await fetch(url)
  if (!res.ok) throw new Error('not readable')
  const file = new File([await res.blob()], photo.fileName)
  rememberAppFile(file, url)
  const image = await decodePhoto(file)
  const saved = await getRecentFile(photo.fileName, photo.fileSize)
  const edits: Edits = {
    // Older saves lack the newer settings (as in restoreImage).
    adjustments: { ...DEFAULT_ADJUSTMENTS, ...saved?.adjustments },
    masks: (saved?.masks ?? []).map((m) => ({ ...m, enabled: m.enabled ?? true, adjustments: { ...DEFAULT_MASK_ADJUSTMENTS, ...m.adjustments } })),
    rotation: saved?.rotation ?? exifOrientationToRotation(image.orientation),
  }
  renderer.uploadImage(image.data, image.width, image.height)
  const looks = edits.masks.filter((m) => m.enabled)
  if (looks.length) renderer.updateMaskLayers(await rasterize(worker, looks, image.width, image.height))
  return toJpeg(renderer, edits, image.hdr, image.details ?? '')
}

/**
 * Shares every liked photo at once, each with its own edits, however many
 * folders they're from. They're prepared one at a time on a renderer of their
 * own, so the open photo stays as it is.
 */
export async function shareLiked(anchor: DOMRect): Promise<void> {
  if (useShareProgress.getState().progress) return
  // The open photo's last edits may not be saved yet.
  await persistCurrentEdits()
  await loadLikes()
  const photos = [...useLikesStore.getState().photos].reverse() // in the order they were liked
  if (!photos.length) throw new Error('No photo is liked yet.')
  const batch = Date.now()
  const failed: string[] = []
  const worker = new Worker(new URL('../masks/mask-worker.ts', import.meta.url), { type: 'module' })
  let renderer: Renderer | null = null
  useShareProgress.setState({ progress: { done: 0, total: photos.length }, cancelled: false })
  try {
    renderer = await createRenderer(document.createElement('canvas'))
    for (const [i, photo] of photos.entries()) {
      try {
        const jpeg = await likedJpeg(photo, renderer, worker)
        if (useShareProgress.getState().cancelled) return
        await send({ batch, name: jpegName(photo.fileName) }, jpeg)
      } catch (e) {
        console.warn(`Couldn’t prepare ${likeKey(photo)}:`, e)
        failed.push(photo.fileName)
      }
      if (useShareProgress.getState().cancelled) return
      useShareProgress.setState({ progress: { done: i + 1, total: photos.length } })
    }
  } finally {
    renderer?.destroy()
    worker.terminate()
    useShareProgress.setState({ progress: null })
  }
  const ready = photos.length - failed.length
  if (failed.length) {
    const names = failed.slice(0, 5).join(', ') + (failed.length > 5 ? ` and ${failed.length - 5} more` : '')
    const problem = `Not found, or can’t be opened: ${names}.`
    if (!ready) throw new Error(problem)
    if (!confirm(`${problem} Share the other ${ready === 1 ? 'photo' : `${ready} photos`}?`)) return
  }
  await send({ batch, show: 1, ...place(anchor) })
}
