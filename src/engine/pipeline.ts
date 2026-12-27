import { createProgram, VERTEX_SHADER } from './shader-compiler'
import { createFloatTexture, createMaskTexture, createWhiteMaskTexture, createFramebuffer, updateMaskTexture, type Framebuffer } from './textures'
import type { GlobalAdjustments, ImagePixels } from '../state/types'
import type { MaskAdjustments } from '../masks/types'
import layerAdjustmentsShader from './shaders/layer-adjustments.glsl?raw'
import adjustShader from './shaders/adjust.glsl?raw'
import compositeShader from './shaders/composite.glsl?raw'
import { canvasColorSpace } from './color-space'
import { histogramOf, type HdrOptions, type HistogramData, type LayerInput, type Renderer, type SdrRender } from './renderer'
import { qualifierUniforms } from './qualifier'

// Poor-man's #include: both shaders declare a marker comment that we swap
// for the shared applyLayerAdjustments() implementation at module load.
const INCLUDE_MARKER = '//INCLUDE:layer-adjustments'
const injectLayerAdjustments = (src: string): string => src.replace(INCLUDE_MARKER, layerAdjustmentsShader)

const ADJUST_SHADER_SRC = injectLayerAdjustments(adjustShader)
const COMPOSITE_SHADER_SRC = injectLayerAdjustments(compositeShader)

// Uniform names for the shared adjustment stack — identical in both shaders.
const LAYER_UNIFORM_NAMES: string[] = [
  'uExposure', 'uContrast', 'uHighlights', 'uShadows',
  'uWhites', 'uBlacks', 'uTemperature', 'uTint', 'uVibrance', 'uSaturation',
  ...Array.from({ length: 8 }, (_, i) => `uHslHue[${i}]`),
  ...Array.from({ length: 8 }, (_, i) => `uHslSat[${i}]`),
  ...Array.from({ length: 8 }, (_, i) => `uHslLum[${i}]`),
  'uShadowsHue', 'uShadowsSat', 'uMidtonesHue', 'uMidtonesSat',
  'uHighlightsHue', 'uHighlightsSat', 'uQualifier', 'uShowKey',
]

// Puts Display P3 on the canvas where the browser can; says which it is.
function setColorSpace(gl: WebGL2RenderingContext): PredefinedColorSpace {
  if (canvasColorSpace === 'srgb' || !('drawingBufferColorSpace' in gl)) return 'srgb'
  gl.drawingBufferColorSpace = canvasColorSpace
  return gl.drawingBufferColorSpace
}

// The WebGL 2 renderer: SDR only. The fallback where WebGPU (gpu-pipeline.ts)
// isn't available.
export class RenderPipeline implements Renderer {
  readonly kind = 'webgl' as const
  readonly hdrDisplay = false
  private gl: WebGL2RenderingContext
  private adjustProgram: WebGLProgram
  private compositeProgram: WebGLProgram
  private originalTexture: WebGLTexture | null = null
  private adjustFbo: Framebuffer | null = null
  private composeFbo: Framebuffer | null = null
  private defaultMaskTexture: WebGLTexture | null = null
  private maskTextures: WebGLTexture[] = []
  private maskLayerData: Uint8Array[] = []
  private imageWidth = 0
  private imageHeight = 0
  private vao: WebGLVertexArrayObject
  private canvas: HTMLCanvasElement
  private adjustUniforms: Map<string, WebGLUniformLocation | null> = new Map()
  private compositeUniforms: Map<string, WebGLUniformLocation | null> = new Map()
  private histReadBuffer: Uint8Array | null = null
  private readonly colorSpace: PredefinedColorSpace

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    })
    if (!gl) throw new Error('WebGL 2 not supported')
    this.gl = gl
    this.colorSpace = setColorSpace(gl)

    // Required extensions for float textures
    gl.getExtension('EXT_color_buffer_float')
    gl.getExtension('OES_texture_float_linear')

    this.adjustProgram = createProgram(gl, VERTEX_SHADER, ADJUST_SHADER_SRC)
    this.compositeProgram = createProgram(gl, VERTEX_SHADER, COMPOSITE_SHADER_SRC)

    // Cache uniform locations to avoid per-frame lookups.
    const adjustUniformNames = ['uImage', 'uRotation', ...LAYER_UNIFORM_NAMES]
    this.cacheUniforms(this.adjustProgram, this.adjustUniforms, adjustUniformNames)

    const compositeUniformNames = [
      'uOriginal', 'uAdjusted', 'uMask', 'uHasMask', 'uInvertMask',
      'uSharpness', 'uRotation', 'uDirectSample', 'uFinalPass', 'uSrgbOut',
      ...LAYER_UNIFORM_NAMES,
    ]
    this.cacheUniforms(this.compositeProgram, this.compositeUniforms, compositeUniformNames)

    // Empty VAO for full-screen triangle
    this.vao = gl.createVertexArray()!
  }

  private cacheUniforms(program: WebGLProgram, cache: Map<string, WebGLUniformLocation | null>, names: string[]): void {
    for (const name of names) {
      cache.set(name, this.gl.getUniformLocation(program, name))
    }
  }

  uploadImage(data: ImagePixels, width: number, height: number): void {
    const gl = this.gl

    // Clean up old resources
    if (this.originalTexture) gl.deleteTexture(this.originalTexture)
    if (this.adjustFbo) {
      gl.deleteFramebuffer(this.adjustFbo.fbo)
      gl.deleteTexture(this.adjustFbo.texture)
    }
    if (this.composeFbo) {
      gl.deleteFramebuffer(this.composeFbo.fbo)
      gl.deleteTexture(this.composeFbo.texture)
    }

    this.imageWidth = width
    this.imageHeight = height
    this.originalTexture = createFloatTexture(gl, width, height, data)
    this.adjustFbo = createFramebuffer(gl, width, height)
    this.composeFbo = createFramebuffer(gl, width, height)

    // Default all-white mask (for no-mask composite pass). Size-independent,
    // so it's created once and kept across image loads.
    if (!this.defaultMaskTexture) this.defaultMaskTexture = createWhiteMaskTexture(gl)

    // Clear per-layer mask textures
    for (const tex of this.maskTextures) gl.deleteTexture(tex)
    this.maskTextures = []
    this.maskLayerData = []
  }

  updateMaskLayers(layers: Uint8Array[]): void {
    const gl = this.gl

    // Delete excess textures
    while (this.maskTextures.length > layers.length) {
      gl.deleteTexture(this.maskTextures.pop()!)
    }

    // Update existing or create new textures
    for (let i = 0; i < layers.length; i++) {
      if (i < this.maskTextures.length) {
        updateMaskTexture(gl, this.maskTextures[i], this.imageWidth, this.imageHeight, layers[i])
      } else {
        this.maskTextures.push(createMaskTexture(gl, this.imageWidth, this.imageHeight, layers[i]))
      }
    }

    // Keep references for full-res export. The rasters are transferred to us
    // from the mask worker and never mutated afterwards, so no copy is needed.
    this.maskLayerData = layers
  }

  render(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    canvasWidth: number,
    canvasHeight: number,
    showOriginal: boolean,
    rotation: number = 0,
    _hdr?: HdrOptions,
    keyLayer: number | null = null,
  ): void {
    const gl = this.gl
    if (!this.originalTexture || !this.adjustFbo || !this.composeFbo || !this.defaultMaskTexture) return

    const rotationSteps = Math.round(rotation / 90) % 4

    if (showOriginal) {
      this.renderOriginal(canvasWidth, canvasHeight, rotationSteps)
      return
    }

    // Pass 1: Apply global adjustments (render to adjustFbo)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.adjustFbo.fbo)
    gl.viewport(0, 0, this.imageWidth, this.imageHeight)
    gl.useProgram(this.adjustProgram)
    gl.bindVertexArray(this.vao)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.originalTexture)
    gl.uniform1i(this.adjustUniforms.get('uImage')!, 0)

    this.setLayerUniforms(this.adjustUniforms, adjustments)
    gl.uniform1i(this.adjustUniforms.get('uShowKey')!, keyLayer === -1 ? 1 : 0)
    gl.uniform1i(this.adjustUniforms.get('uRotation')!, rotationSteps)

    gl.drawArrays(gl.TRIANGLES, 0, 3)

    // Pass 2+: Composite with mask layers (or no-mask finalize)
    gl.useProgram(this.compositeProgram)
    gl.bindVertexArray(this.vao)

    // A selection is shown as it is there: without the looks after it.
    const numLayers = Math.min(this.maskTextures.length, maskLayerAdjustments.length, keyLayer === null ? Infinity : keyLayer + 1)
    const sharpness = keyLayer === null ? adjustments.sharpness : 0

    if (numLayers === 0) {
      // No masks — single final composite (encoding + sharpening only)
      this.drawCompositePass(
        this.adjustFbo.texture, this.defaultMaskTexture,
        null, 0, sharpness, rotationSteps, 1,
        null, canvasWidth, canvasHeight,
      )
    } else {
      // Multi-layer mask compositing with ping-pong FBOs
      let sourceTex = this.adjustFbo.texture
      const pingPong = [this.composeFbo, this.adjustFbo]

      for (let i = 0; i < numLayers; i++) {
        const isFinal = i === numLayers - 1

        this.drawCompositePass(
          sourceTex, this.maskTextures[i],
          maskLayerAdjustments[i], 1,
          sharpness, rotationSteps, isFinal ? 1 : 0,
          isFinal ? null : pingPong[i % 2],
          canvasWidth, canvasHeight, i === keyLayer,
        )

        if (!isFinal) {
          sourceTex = pingPong[i % 2].texture
        }
      }
    }
  }

  // Draw a single composite pass to either an FBO or the screen
  private drawCompositePass(
    sourceTex: WebGLTexture,
    maskTex: WebGLTexture,
    maskAdj: MaskAdjustments | null,
    hasMask: number,
    sharpness: number,
    rotationSteps: number,
    finalPass: number,
    destFbo: Framebuffer | null,  // null = screen
    canvasWidth: number,
    canvasHeight: number,
    showKey = false,
  ): void {
    const gl = this.gl

    if (destFbo) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, destFbo.fbo)
      gl.viewport(0, 0, this.imageWidth, this.imageHeight)
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      if (this.canvas.width !== canvasWidth || this.canvas.height !== canvasHeight) {
        this.canvas.width = canvasWidth
        this.canvas.height = canvasHeight
      }
      gl.viewport(0, 0, canvasWidth, canvasHeight)
    }

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.originalTexture!)
    gl.uniform1i(this.compositeUniforms.get('uOriginal')!, 0)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, sourceTex)
    gl.uniform1i(this.compositeUniforms.get('uAdjusted')!, 1)

    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, maskTex)
    gl.uniform1i(this.compositeUniforms.get('uMask')!, 2)

    gl.uniform1i(this.compositeUniforms.get('uHasMask')!, hasMask)
    gl.uniform1i(this.compositeUniforms.get('uInvertMask')!, 0)
    gl.uniform1f(this.compositeUniforms.get('uSharpness')!, sharpness)
    gl.uniform1i(this.compositeUniforms.get('uRotation')!, rotationSteps)
    gl.uniform1i(this.compositeUniforms.get('uDirectSample')!, 0)
    gl.uniform1i(this.compositeUniforms.get('uFinalPass')!, finalPass)
    gl.uniform1i(this.compositeUniforms.get('uSrgbOut')!, this.colorSpace === 'srgb' ? 1 : 0)

    this.setLayerUniforms(this.compositeUniforms, maskAdj)
    gl.uniform1i(this.compositeUniforms.get('uShowKey')!, showKey ? 1 : 0)

    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  // Render at full resolution for export
  async renderFullRes(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number = 0,
  ): Promise<SdrRender> {
    // A photo turned 90° or 270° exports at its turned size, and every pass
    // works at that size (the first pass turns it), so nothing is resampled.
    const turned = (Math.round(rotation / 90) % 4) % 2 !== 0
    const outWidth = turned ? this.imageHeight : this.imageWidth
    const outHeight = turned ? this.imageWidth : this.imageHeight
    const exportCanvas = document.createElement('canvas')
    exportCanvas.width = outWidth
    exportCanvas.height = outHeight

    const gl = exportCanvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false })
    if (!gl) throw new Error('WebGL 2 not available for export')

    gl.getExtension('EXT_color_buffer_float')
    gl.getExtension('OES_texture_float_linear')

    // Recreate programs in new context (uses the same injected shader sources)
    const adjProg = createProgram(gl, VERTEX_SHADER, ADJUST_SHADER_SRC)
    const compProg = createProgram(gl, VERTEX_SHADER, COMPOSITE_SHADER_SRC)
    const vao = gl.createVertexArray()!

    // Read back original data from main context
    const mainGl = this.gl
    const fbo = mainGl.createFramebuffer()!
    mainGl.bindFramebuffer(mainGl.FRAMEBUFFER, fbo)
    mainGl.framebufferTexture2D(mainGl.FRAMEBUFFER, mainGl.COLOR_ATTACHMENT0, mainGl.TEXTURE_2D, this.originalTexture!, 0)
    const pixels = new Float32Array(this.imageWidth * this.imageHeight * 4)
    mainGl.readPixels(0, 0, this.imageWidth, this.imageHeight, mainGl.RGBA, mainGl.FLOAT, pixels)
    mainGl.bindFramebuffer(mainGl.FRAMEBUFFER, null)
    mainGl.deleteFramebuffer(fbo)

    const origTex = createFloatTexture(gl, this.imageWidth, this.imageHeight, pixels)
    const adjFbo = createFramebuffer(gl, outWidth, outHeight)
    const rotationStepsExport = Math.round(rotation / 90) % 4

    // Pass 1: Global adjust
    gl.bindFramebuffer(gl.FRAMEBUFFER, adjFbo.fbo)
    gl.viewport(0, 0, outWidth, outHeight)
    gl.useProgram(adjProg)
    gl.bindVertexArray(vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, origTex)
    gl.uniform1i(gl.getUniformLocation(adjProg, 'uImage'), 0)
    this.setLayerUniformsOnProgram(gl, adjProg, adjustments)
    gl.uniform1i(gl.getUniformLocation(adjProg, 'uRotation'), rotationStepsExport)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    // Create per-layer mask textures from stored raster data
    const numLayers = Math.min(this.maskLayerData.length, maskLayerAdjustments.length)
    const exportMaskTextures: WebGLTexture[] = []
    for (let i = 0; i < numLayers; i++) {
      exportMaskTextures.push(createMaskTexture(gl, this.imageWidth, this.imageHeight, this.maskLayerData[i]))
    }

    // Pass 2+: Composite with mask layers
    gl.useProgram(compProg)
    gl.bindVertexArray(vao)

    if (numLayers === 0) {
      // No masks — finalize with encoding + sharpening
      const defaultMask = createWhiteMaskTexture(gl)

      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, outWidth, outHeight)
      this.setCompositePassOnProgram(gl, compProg, origTex, adjFbo.texture, defaultMask,
        null, 0, adjustments.sharpness, rotationStepsExport, 1)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.deleteTexture(defaultMask)
    } else {
      // Multi-layer compositing
      let sourceTex = adjFbo.texture
      const compFbo = numLayers > 1 ? createFramebuffer(gl, outWidth, outHeight) : null
      const pingPong = compFbo ? [compFbo, adjFbo] : [adjFbo]

      for (let i = 0; i < numLayers; i++) {
        const isFinal = i === numLayers - 1

        if (isFinal) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null)
          gl.viewport(0, 0, outWidth, outHeight)
        } else {
          const dest = pingPong[i % 2]
          gl.bindFramebuffer(gl.FRAMEBUFFER, dest.fbo)
          gl.viewport(0, 0, outWidth, outHeight)
        }

        this.setCompositePassOnProgram(gl, compProg, origTex, sourceTex, exportMaskTextures[i],
          maskLayerAdjustments[i], 1, adjustments.sharpness, rotationStepsExport, isFinal ? 1 : 0)
        gl.drawArrays(gl.TRIANGLES, 0, 3)

        if (!isFinal) {
          sourceTex = pingPong[i % 2].texture
        }
      }

      if (compFbo) {
        gl.deleteFramebuffer(compFbo.fbo)
        gl.deleteTexture(compFbo.texture)
      }
    }

    const data = new Uint8ClampedArray(outWidth * outHeight * 4)
    gl.readPixels(0, 0, outWidth, outHeight, gl.RGBA, gl.UNSIGNED_BYTE, data)
    // Frees everything the export made, its canvas included.
    gl.getExtension('WEBGL_lose_context')?.loseContext()

    // WebGL's first row is the bottom one.
    const rowBytes = outWidth * 4
    const row = new Uint8ClampedArray(rowBytes)
    for (let top = 0, bottom = outHeight - 1; top < bottom; top++, bottom--) {
      row.set(data.subarray(top * rowBytes, (top + 1) * rowBytes))
      data.copyWithin(top * rowBytes, bottom * rowBytes, (bottom + 1) * rowBytes)
      data.set(row, bottom * rowBytes)
    }
    return { data, width: outWidth, height: outHeight, colorSpace: this.colorSpace }
  }

  // Set all composite uniforms on a given program (for export context)
  private setCompositePassOnProgram(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    origTex: WebGLTexture,
    sourceTex: WebGLTexture,
    maskTex: WebGLTexture,
    maskAdj: MaskAdjustments | null,
    hasMask: number,
    sharpness: number,
    rotationSteps: number,
    finalPass: number,
  ): void {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, origTex)
    gl.uniform1i(gl.getUniformLocation(program, 'uOriginal'), 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, sourceTex)
    gl.uniform1i(gl.getUniformLocation(program, 'uAdjusted'), 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, maskTex)
    gl.uniform1i(gl.getUniformLocation(program, 'uMask'), 2)

    gl.uniform1i(gl.getUniformLocation(program, 'uHasMask'), hasMask)
    gl.uniform1i(gl.getUniformLocation(program, 'uInvertMask'), 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uSharpness'), sharpness)
    gl.uniform1i(gl.getUniformLocation(program, 'uRotation'), rotationSteps)
    gl.uniform1i(gl.getUniformLocation(program, 'uDirectSample'), 0)
    gl.uniform1i(gl.getUniformLocation(program, 'uFinalPass'), finalPass)
    gl.uniform1i(gl.getUniformLocation(program, 'uSrgbOut'), this.colorSpace === 'srgb' ? 1 : 0)

    this.setLayerUniformsOnProgram(gl, program, maskAdj)
  }

  // Render just the original (for before/after)
  private renderOriginal(canvasWidth: number, canvasHeight: number, rotationSteps: number = 0): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (this.canvas.width !== canvasWidth || this.canvas.height !== canvasHeight) {
      this.canvas.width = canvasWidth
      this.canvas.height = canvasHeight
    }
    gl.viewport(0, 0, canvasWidth, canvasHeight)
    gl.useProgram(this.compositeProgram)
    gl.bindVertexArray(this.vao)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.originalTexture!)
    gl.uniform1i(this.compositeUniforms.get('uOriginal')!, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.originalTexture!)
    gl.uniform1i(this.compositeUniforms.get('uAdjusted')!, 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.defaultMaskTexture!)
    gl.uniform1i(this.compositeUniforms.get('uMask')!, 2)
    gl.uniform1i(this.compositeUniforms.get('uHasMask')!, 0)
    gl.uniform1i(this.compositeUniforms.get('uInvertMask')!, 0)
    gl.uniform1f(this.compositeUniforms.get('uSharpness')!, 0)
    gl.uniform1i(this.compositeUniforms.get('uRotation')!, rotationSteps)
    gl.uniform1i(this.compositeUniforms.get('uDirectSample')!, 1)
    gl.uniform1i(this.compositeUniforms.get('uFinalPass')!, 1)
    gl.uniform1i(this.compositeUniforms.get('uSrgbOut')!, this.colorSpace === 'srgb' ? 1 : 0)
    this.setLayerUniforms(this.compositeUniforms, null)
    gl.uniform1i(this.compositeUniforms.get('uShowKey')!, 0)

    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  async readLayerInput(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    layer: number,
    rotation: number,
  ): Promise<LayerInput> {
    const { width, height } = this.canvas
    this.render({ ...adjustments, sharpness: 0 }, maskLayerAdjustments.slice(0, Math.max(0, layer)), width, height, layer < 0, rotation)
    const gl = this.gl
    const bytes = new Uint8Array(width * height * 4)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
    // Encoded, in the canvas's colors, bottom row first → linear Display P3.
    const data = new Float32Array(bytes.length)
    const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const from = ((height - 1 - y) * width + x) * 4
        const to = (y * width + x) * 4
        let [r, g, b] = [linear(bytes[from] / 255), linear(bytes[from + 1] / 255), linear(bytes[from + 2] / 255)]
        if (this.colorSpace === 'srgb') {
          [r, g, b] = [
            0.822462 * r + 0.177538 * g,
            0.0331942 * r + 0.9668058 * g,
            0.0170826 * r + 0.0723974 * g + 0.9105199 * b,
          ]
        }
        data[to] = r
        data[to + 1] = g
        data[to + 2] = b
        data[to + 3] = 1
      }
    }
    return { data, width, height }
  }

  async readHistogramData(): Promise<HistogramData> {
    const gl = this.gl
    // Read the entire drawing buffer — the canvas backing store contains only
    // the image (no letterbox), so a full read is representative. A fixed-size
    // corner read crops the image and can sample out-of-bounds black.
    const w = gl.drawingBufferWidth
    const h = gl.drawingBufferHeight

    const byteLen = w * h * 4
    if (!this.histReadBuffer || this.histReadBuffer.length !== byteLen) {
      this.histReadBuffer = new Uint8Array(byteLen)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, this.histReadBuffer)
    return histogramOf(this.histReadBuffer, w * h)
  }

  // The display canvas, scaled down (preserveDrawingBuffer keeps it readable).
  async previewDataUrl(maxSize: number): Promise<string | null> {
    const scale = Math.min(1, maxSize / Math.max(this.canvas.width, this.canvas.height))
    const small = document.createElement('canvas')
    small.width = Math.max(1, Math.round(this.canvas.width * scale))
    small.height = Math.max(1, Math.round(this.canvas.height * scale))
    const ctx = small.getContext('2d', { colorSpace: this.colorSpace })
    if (!ctx) return null
    ctx.drawImage(this.canvas, 0, 0, small.width, small.height)
    return small.toDataURL('image/jpeg', 0.6)
  }

  // Shared layer-uniform setter — drives both adjust and composite programs.
  // `adj === null` zeroes everything (for no-mask compositing and renderOriginal).
  private setLayerUniforms(cache: Map<string, WebGLUniformLocation | null>, adj: GlobalAdjustments | null): void {
    const gl = this.gl
    gl.uniform1f(cache.get('uExposure')!, adj?.exposure ?? 0)
    gl.uniform1f(cache.get('uContrast')!, adj?.contrast ?? 0)
    gl.uniform1f(cache.get('uHighlights')!, adj?.highlights ?? 0)
    gl.uniform1f(cache.get('uShadows')!, adj?.shadows ?? 0)
    gl.uniform1f(cache.get('uWhites')!, adj?.whites ?? 0)
    gl.uniform1f(cache.get('uBlacks')!, adj?.blacks ?? 0)
    gl.uniform1f(cache.get('uTemperature')!, adj?.temperature ?? 0)
    gl.uniform1f(cache.get('uTint')!, adj?.tint ?? 0)
    gl.uniform1f(cache.get('uVibrance')!, adj?.vibrance ?? 0)
    gl.uniform1f(cache.get('uSaturation')!, adj?.saturation ?? 0)

    for (let i = 0; i < 8; i++) {
      gl.uniform1f(cache.get(`uHslHue[${i}]`)!, adj?.hslHue?.[i] ?? 0)
      gl.uniform1f(cache.get(`uHslSat[${i}]`)!, adj?.hslSaturation?.[i] ?? 0)
      gl.uniform1f(cache.get(`uHslLum[${i}]`)!, adj?.hslLuminance?.[i] ?? 0)
    }

    gl.uniform1f(cache.get('uShadowsHue')!, adj?.shadowsHue ?? 0)
    gl.uniform1f(cache.get('uShadowsSat')!, adj?.shadowsSat ?? 0)
    gl.uniform1f(cache.get('uMidtonesHue')!, adj?.midtonesHue ?? 0)
    gl.uniform1f(cache.get('uMidtonesSat')!, adj?.midtonesSat ?? 0)
    gl.uniform1f(cache.get('uHighlightsHue')!, adj?.highlightsHue ?? 0)
    gl.uniform1f(cache.get('uHighlightsSat')!, adj?.highlightsSat ?? 0)
    gl.uniform4fv(cache.get('uQualifier')!, qualifierUniforms(adj?.qualifier))
  }

  // Uniform setter for the export context (no uniform cache available —
  // programs are created fresh on a one-shot GL context).
  private setLayerUniformsOnProgram(gl: WebGL2RenderingContext, program: WebGLProgram, adj: GlobalAdjustments | null): void {
    gl.uniform1f(gl.getUniformLocation(program, 'uExposure'), adj?.exposure ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uContrast'), adj?.contrast ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uHighlights'), adj?.highlights ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uShadows'), adj?.shadows ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uWhites'), adj?.whites ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uBlacks'), adj?.blacks ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uTemperature'), adj?.temperature ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uTint'), adj?.tint ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uVibrance'), adj?.vibrance ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uSaturation'), adj?.saturation ?? 0)

    for (let i = 0; i < 8; i++) {
      gl.uniform1f(gl.getUniformLocation(program, `uHslHue[${i}]`), adj?.hslHue?.[i] ?? 0)
      gl.uniform1f(gl.getUniformLocation(program, `uHslSat[${i}]`), adj?.hslSaturation?.[i] ?? 0)
      gl.uniform1f(gl.getUniformLocation(program, `uHslLum[${i}]`), adj?.hslLuminance?.[i] ?? 0)
    }

    gl.uniform1f(gl.getUniformLocation(program, 'uShadowsHue'), adj?.shadowsHue ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uShadowsSat'), adj?.shadowsSat ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uMidtonesHue'), adj?.midtonesHue ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uMidtonesSat'), adj?.midtonesSat ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uHighlightsHue'), adj?.highlightsHue ?? 0)
    gl.uniform1f(gl.getUniformLocation(program, 'uHighlightsSat'), adj?.highlightsSat ?? 0)
    gl.uniform4fv(gl.getUniformLocation(program, 'uQualifier'), qualifierUniforms(adj?.qualifier))
  }

  getImageDimensions(): { width: number; height: number } {
    return { width: this.imageWidth, height: this.imageHeight }
  }

  destroy(): void {
    const gl = this.gl
    if (this.originalTexture) gl.deleteTexture(this.originalTexture)
    if (this.adjustFbo) {
      gl.deleteFramebuffer(this.adjustFbo.fbo)
      gl.deleteTexture(this.adjustFbo.texture)
    }
    if (this.composeFbo) {
      gl.deleteFramebuffer(this.composeFbo.fbo)
      gl.deleteTexture(this.composeFbo.texture)
    }
    if (this.defaultMaskTexture) gl.deleteTexture(this.defaultMaskTexture)
    for (const tex of this.maskTextures) gl.deleteTexture(tex)
    gl.deleteProgram(this.adjustProgram)
    gl.deleteProgram(this.compositeProgram)
    gl.deleteVertexArray(this.vao)
  }
}
