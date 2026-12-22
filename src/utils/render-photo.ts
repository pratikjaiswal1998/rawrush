import { getPipeline } from '../components/Canvas'
import type { HdrRender, Renderer, SdrRender } from '../engine/renderer'
import type { MaskAdjustments } from '../masks/types'
import { decodeSdrVersion } from '../raw/decode-photo'
import { encodeHdrJpeg } from '../raw/native-decode'
import { useEditorStore } from '../state/editor-store'
import { useHdrStore } from '../state/hdr-store'
import type { GlobalAdjustments, ImagePixels } from '../state/types'
import { encodeImage } from './file-io'

// The photo on screen with its edits, as they are when an export starts.
interface Edited {
  renderer: Renderer
  image: ImagePixels
  adjustments: GlobalAdjustments
  looks: MaskAdjustments[]
  rotation: number
}

function edited(): Edited {
  const renderer = getPipeline()
  const { originalImage: image, adjustments, masks, rotation } = useEditorStore.getState()
  if (!renderer || !image) throw new Error('No photo is open.')
  return { renderer, image, adjustments, looks: masks.filter((m) => m.enabled).map((m) => m.adjustments), rotation }
}

async function sdrOf({ renderer, image, adjustments, looks, rotation }: Edited): Promise<SdrRender> {
  if (!useHdrStore.getState().decoded) return renderer.renderFullRes(adjustments, looks, rotation)
  const version = await decodeSdrVersion().catch(() => null)
  if (useEditorStore.getState().originalImage !== image) throw new Error('The photo changed before it was ready. Please try again.')
  return version
    ? renderer.renderFullRes(adjustments, looks, rotation, undefined, version)
    : renderer.renderFullRes(adjustments, looks, rotation, { hdr: true, display: false, headroom: 1 }) // the file is gone: fit the HDR version
}

/** An HDR photo is on screen in HDR, by a renderer that can export it. */
export const canRenderHdr = (): boolean => useHdrStore.getState().decoded && !!getPipeline()?.renderFullResHdr

/** The photo with its edits at full size in SDR, as it looks with HDR off. */
export const renderSdr = async (): Promise<SdrRender> => sdrOf(edited())

/** The same in HDR (canRenderHdr), highlights within `headroom` if given. */
export async function renderHdr(headroom?: number): Promise<HdrRender> {
  const { renderer, adjustments, looks, rotation } = edited()
  return renderer.renderFullResHdr!(adjustments, looks, rotation, headroom)
}

/**
 * A full-size JPEG of the photo with its edits. With `hdr` (canRenderHdr), a
 * gain map in it brings back the HDR highlights; apps that don't know gain
 * maps show the same picture as without.
 */
export async function photoJpeg(quality: number, hdr: boolean): Promise<Blob> {
  const photo = edited()
  if (!hdr) return encodeImage(await sdrOf(photo), 'jpeg', quality)
  const bright = await photo.renderer.renderFullResHdr!(photo.adjustments, photo.looks, photo.rotation)
  return encodeHdrJpeg(bright, await sdrOf(photo), quality / 100)
}
