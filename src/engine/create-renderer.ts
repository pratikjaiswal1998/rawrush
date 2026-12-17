import { GpuPipeline } from './gpu-pipeline'
import { RenderPipeline } from './pipeline'
import type { Renderer } from './renderer'

/**
 * WebGPU where available (it can show HDR), else WebGL 2. Test hook:
 * localStorage 'rawrush-renderer' = 'webgl' forces the WebGL renderer.
 */
export async function createRenderer(canvas: HTMLCanvasElement): Promise<Renderer> {
  let forceWebGL = false
  try { forceWebGL = localStorage.getItem('rawrush-renderer') === 'webgl' } catch { /* storage unavailable */ }
  if (!forceWebGL) {
    try {
      const gpu = await GpuPipeline.create(canvas)
      if (gpu) return gpu
    } catch (e) {
      console.warn('WebGPU renderer unavailable, using WebGL:', e)
    }
  }
  return new RenderPipeline(canvas)
}
