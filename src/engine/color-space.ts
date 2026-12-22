import type { SdrRender } from './renderer'

/**
 * The renderers work in Display P3, the colors iPhone photos hold and Apple's
 * screens show, and their pictures go out in it, on screen and in exports
 * alike. A browser without Display P3 canvases gets sRGB pictures instead, with
 * the colors outside sRGB clipped.
 */
export const canvasColorSpace: PredefinedColorSpace = (() => {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d', { colorSpace: 'display-p3' })
    if (context?.getContextAttributes().colorSpace === 'display-p3') return 'display-p3'
  } catch { /* an older browser */ }
  return 'srgb'
})()

/** A render on a 2D canvas in its color space, for the browser's encoders. */
export function renderToCanvas({ data, width, height, colorSpace }: SdrRender): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d', { colorSpace })!.putImageData(new ImageData(data, width, height, { colorSpace }), 0, 0)
  return canvas
}
