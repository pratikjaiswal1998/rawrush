/** Where the photo sits in a video's frame, as set in the export preview. */
export interface Framing {
  /** 1 = the whole photo just fits the frame. */
  zoom: number
  /** The photo's center from the frame's, as fractions of the frame's size. */
  x: number
  y: number
}

export interface Size { w: number; h: number }

export const FIT: Framing = { zoom: 1, x: 0, y: 0 }
export const MIN_ZOOM = 0.5
export const MAX_ZOOM = 4

function fitScale(frame: Size, photo: Size): number {
  const across = frame.w / photo.w
  const down = frame.h / photo.h
  const fit = Math.min(across, down)
  const fill = Math.max(across, down)
  // The photo's own shape, apart from rounding to whole pixels: cover the
  // frame, or a hairline of background would show.
  return fill / fit < 1.005 ? fill : fit
}

/** The zoom at which the photo covers the whole frame, no background left. */
export function fillZoom(frame: Size, photo: Size): number {
  return Math.min(MAX_ZOOM, Math.max(frame.w / photo.w, frame.h / photo.h) / fitScale(frame, photo))
}

/** The photo's rect in the frame, in the frame's units, from its top left. */
export function placePhoto(frame: Size, photo: Size, framing: Framing): { x: number; y: number; w: number; h: number } {
  const scale = fitScale(frame, photo) * framing.zoom
  const w = photo.w * scale
  const h = photo.h * scale
  return { x: (0.5 + framing.x) * frame.w - w / 2, y: (0.5 + framing.y) * frame.h - h / 2, w, h }
}

/**
 * Keeps the zoom in range and the photo in place: one wider than the frame
 * always covers its width, a narrower one stays inside it (same for height).
 */
export function clampFraming(frame: Size, photo: Size, framing: Framing): Framing {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, framing.zoom))
  const scale = fitScale(frame, photo) * zoom
  const roomX = Math.abs(1 - (photo.w * scale) / frame.w) / 2
  const roomY = Math.abs(1 - (photo.h * scale) / frame.h) / 2
  return {
    zoom,
    x: Math.min(roomX, Math.max(-roomX, framing.x)),
    y: Math.min(roomY, Math.max(-roomY, framing.y)),
  }
}

/** Zooms by `factor`, keeping the point (px, py) still (fractions of the frame from its center). */
export function zoomAt(framing: Framing, factor: number, px: number, py: number): Framing {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, framing.zoom * factor))
  const k = zoom / framing.zoom
  return { zoom, x: px - (px - framing.x) * k, y: py - (py - framing.y) * k }
}
