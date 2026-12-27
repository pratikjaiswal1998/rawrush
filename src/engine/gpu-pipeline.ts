import type { GlobalAdjustments, ImagePixels } from '../state/types'
import type { MaskAdjustments } from '../masks/types'
import { canvasColorSpace, renderToCanvas } from './color-space'
import { halfLut, histogramOf, histogramOfHdr, SDR, type HdrOptions, type HdrRender, type HistogramData, type LayerInput, type Renderer, type SdrRender } from './renderer'
import { qualifierUniforms } from './qualifier'
import shaderSource from './shaders/renderer.wgsl?raw'

// Float32 pixels (the page's own decoders) → the half-float original.
const CONVERT_SHADER = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return vec4f(p, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureLoad(src, vec2i(pos.xy), 0);
}`

const HALF: GPUTextureFormat = 'rgba16float'
const BYTES: GPUTextureFormat = 'rgba8unorm'
// Params in renderer.wgsl: 64 four-byte fields.
const PARAMS_BYTES = 256
// Final-pass output (Params.outMode)
const OUT_SDR = 0       // clamped to [0, 1], as the WebGL renderer always did
const OUT_EXTENDED = 1  // HDR, highlights fitted into the headroom
const OUT_LINEAR = 2    // HDR export: linear, nothing clamped above
const OUT_LINEAR_FIT = 3 // linear, highlights fitted into the headroom (HDR video)

interface Frame {
  adjustments: GlobalAdjustments
  maskLayerAdjustments: MaskAdjustments[]
  rotation: number
  showOriginal: boolean
  hdr: HdrOptions
}

interface PassOptions {
  rotation: number
  hasMask: number
  directSample: number
  finalPass: number
  hdr: number
  outMode: number
  sharpness: number
  headroom: number
  srgbOut: number
  showKey?: number
}

/**
 * The WebGPU renderer. Same passes and math as the WebGL one (pipeline.ts):
 * pass 1 applies the global adjustments, then one pass per Local Look. On
 * top, it keeps HDR highlights (values above 1.0) and shows them on an
 * extended-range canvas, which WebGL in Safari/WebKit can't.
 *
 * Intermediates are at the rotated (display) size, so full-size exports of a
 * rotated photo come out the right way round.
 */
export class GpuPipeline implements Renderer {
  readonly kind = 'webgpu' as const
  readonly hdrDisplay: boolean
  /** The canvas's, and that of the SDR pictures. */
  private colorSpace = canvasColorSpace
  /** Called if the GPU device is lost (not on destroy): make a new renderer. */
  onLost: (() => void) | null = null

  private readonly canvas: HTMLCanvasElement
  private readonly device: GPUDevice
  private readonly context: GPUCanvasContext
  private readonly layout: GPUBindGroupLayout
  private readonly pipelineLayout: GPUPipelineLayout
  private readonly module: GPUShaderModule
  private readonly adjustPipeline: GPURenderPipeline
  private readonly compositePipelines = new Map<GPUTextureFormat, GPURenderPipeline>()
  private convertPipeline: GPURenderPipeline | null = null
  private readonly sampler: GPUSampler
  private readonly whiteMask: GPUTexture
  private original: GPUTexture | null = null
  private work: { a: GPUTexture; b: GPUTexture; width: number; height: number } | null = null
  private masks: GPUTexture[] = []
  private readonly uniforms: GPUBuffer[] = []
  private imageWidth = 0
  private imageHeight = 0
  private displayMode: 'sdr' | 'hdr' | null = null
  private last: Frame | null = null
  private destroyed = false

  static async create(canvas: HTMLCanvasElement): Promise<GpuPipeline | null> {
    if (!navigator.gpu) return null
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) return null
    // Full-size exports of big photos need more than the default limits.
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxTextureDimension2D: adapter.limits.maxTextureDimension2D,
        maxBufferSize: adapter.limits.maxBufferSize,
      },
    })
    const context = canvas.getContext('webgpu')
    if (!context) {
      device.destroy()
      return null
    }
    return new GpuPipeline(canvas, device, context)
  }

  private constructor(canvas: HTMLCanvasElement, device: GPUDevice, context: GPUCanvasContext) {
    this.canvas = canvas
    this.device = device
    this.context = context
    device.addEventListener('uncapturederror', (e) => {
      const message = (e as GPUUncapturedErrorEvent).error.message
      console.error('WebGPU:', message)
      window.__rawRushGpuError = message
    })
    void device.lost.then((info) => {
      if (!this.destroyed) {
        console.error('WebGPU device lost:', info.message)
        this.onLost?.()
      }
    })

    // Asking for extended tone mapping and reading it back is how WebGPU
    // says whether this browser can show HDR on a canvas.
    try {
      this.hdrDisplay = this.configure('hdr')
    } catch {
      this.colorSpace = 'srgb' // this browser's WebGPU canvases can't be Display P3
      this.hdrDisplay = this.configure('hdr')
    }
    this.configure('sdr')

    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ]
    this.layout = device.createBindGroupLayout({ entries })
    this.pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] })
    this.module = device.createShaderModule({ code: shaderSource })
    this.adjustPipeline = this.makePipeline('adjustMain', HALF)
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    })
    this.whiteMask = device.createTexture({
      size: [1, 1],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    device.queue.writeTexture({ texture: this.whiteMask }, new Uint8Array([255]), { bytesPerRow: 1 }, [1, 1])
  }

  private configure(mode: 'sdr' | 'hdr'): boolean {
    // Also reconfigure if another device took the canvas meanwhile (React
    // dev mode starts, stops and restarts the renderer).
    if (this.displayMode !== mode || this.context.getConfiguration?.()?.device !== this.device) {
      this.context.configure({
        device: this.device,
        format: HALF,
        colorSpace: this.colorSpace,
        alphaMode: 'opaque',
        toneMapping: { mode: mode === 'hdr' ? 'extended' : 'standard' },
      })
      this.displayMode = mode
    }
    return this.context.getConfiguration?.()?.toneMapping?.mode === 'extended'
  }

  private makePipeline(entryPoint: string, format: GPUTextureFormat): GPURenderPipeline {
    return this.device.createRenderPipeline({
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vs' },
      fragment: { module: this.module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    })
  }

  private compositePipeline(format: GPUTextureFormat): GPURenderPipeline {
    let pipeline = this.compositePipelines.get(format)
    if (!pipeline) {
      pipeline = this.makePipeline('compositeMain', format)
      this.compositePipelines.set(format, pipeline)
    }
    return pipeline
  }

  uploadImage(data: ImagePixels, width: number, height: number): void {
    const device = this.device
    this.original?.destroy()
    this.destroyWork()
    for (const mask of this.masks) mask.destroy()
    this.masks = []
    this.last = null
    this.imageWidth = width
    this.imageHeight = height

    const original = device.createTexture({
      size: [width, height],
      format: HALF,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    })
    if (data instanceof Uint16Array) {
      // Half floats from the Mac app's decoder: upload as they are.
      device.queue.writeTexture({ texture: original }, data as Uint16Array<ArrayBuffer>, { bytesPerRow: width * 8, rowsPerImage: height }, [width, height])
    } else {
      // Float32 from the page's own decoders: convert on the GPU.
      const staging = device.createTexture({
        size: [width, height],
        format: 'rgba32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      })
      device.queue.writeTexture({ texture: staging }, data as Float32Array<ArrayBuffer>, { bytesPerRow: width * 16, rowsPerImage: height }, [width, height])
      if (!this.convertPipeline) {
        const module = device.createShaderModule({ code: CONVERT_SHADER })
        this.convertPipeline = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: HALF }] },
          primitive: { topology: 'triangle-list' },
        })
      }
      const bindGroup = device.createBindGroup({
        layout: this.convertPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: staging.createView() }],
      })
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: original.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      })
      pass.setPipeline(this.convertPipeline)
      pass.setBindGroup(0, bindGroup)
      pass.draw(3)
      pass.end()
      device.queue.submit([encoder.finish()])
      staging.destroy() // freed once the submitted work is done
    }
    this.original = original
  }

  updateMaskLayers(layers: Uint8Array[]): void {
    while (this.masks.length > layers.length) this.masks.pop()!.destroy()
    const w = this.imageWidth
    const h = this.imageHeight
    layers.forEach((raster, i) => {
      if (!this.masks[i]) {
        this.masks[i] = this.device.createTexture({
          size: [w, h],
          format: 'r8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        })
      }
      this.device.queue.writeTexture({ texture: this.masks[i] }, raster as Uint8Array<ArrayBuffer>, { bytesPerRow: w, rowsPerImage: h }, [w, h])
    })
  }

  render(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    canvasWidth: number,
    canvasHeight: number,
    showOriginal: boolean,
    rotation: number = 0,
    hdr: HdrOptions = SDR,
    keyLayer: number | null = null,
  ): void {
    if (!this.original || this.destroyed || canvasWidth < 1 || canvasHeight < 1) return
    this.last = { adjustments, maskLayerAdjustments, rotation, showOriginal, hdr }
    if (this.canvas.width !== canvasWidth || this.canvas.height !== canvasHeight) {
      this.canvas.width = canvasWidth
      this.canvas.height = canvasHeight
    }
    const showHdr = hdr.hdr && hdr.display && this.hdrDisplay
    this.configure(showHdr ? 'hdr' : 'sdr')
    const encoder = this.device.createCommandEncoder()
    this.encodeFrame(encoder, this.last, {
      outMode: hdr.hdr ? OUT_EXTENDED : OUT_SDR,
      headroom: showHdr ? Math.max(1, hdr.headroom) : 1,
    }, this.context.getCurrentTexture().createView(), HALF, keyLayer)
    this.device.queue.submit([encoder.finish()])
  }

  async renderFullRes(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number = 0,
    hdr: HdrOptions = SDR,
  ): Promise<SdrRender> {
    const { width, height } = this.outputSize(rotation)
    const bytes = await this.renderToBytes(
      { adjustments, maskLayerAdjustments, rotation, showOriginal: false, hdr },
      { outMode: hdr.hdr ? OUT_EXTENDED : OUT_SDR, headroom: 1 },
      width, height, BYTES,
    )
    return { data: new Uint8ClampedArray(bytes.buffer as ArrayBuffer), width, height, colorSpace: this.colorSpace }
  }

  async renderFullResHdr(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    rotation: number = 0,
    headroom?: number,
  ): Promise<HdrRender> {
    const { width, height } = this.outputSize(rotation)
    const bytes = await this.renderToBytes(
      { adjustments, maskLayerAdjustments, rotation, showOriginal: false, hdr: { hdr: true, display: false, headroom: 1 } },
      headroom ? { outMode: OUT_LINEAR_FIT, headroom } : { outMode: OUT_LINEAR, headroom: 1 },
      width, height, HALF,
    )
    return { data: new Uint16Array(bytes.buffer as ArrayBuffer), width, height }
  }

  async readLayerInput(
    adjustments: GlobalAdjustments,
    maskLayerAdjustments: MaskAdjustments[],
    layer: number,
    rotation: number,
    hdr: boolean,
  ): Promise<LayerInput> {
    const full = this.outputSize(rotation)
    const scale = Math.min(1, 1024 / Math.max(full.width, full.height))
    const width = Math.max(1, Math.round(full.width * scale))
    const height = Math.max(1, Math.round(full.height * scale))
    const bytes = await this.renderToBytes({
      adjustments: { ...adjustments, sharpness: 0 },
      maskLayerAdjustments: maskLayerAdjustments.slice(0, Math.max(0, layer)),
      rotation,
      showOriginal: layer < 0,
      hdr: { hdr, display: false, headroom: 1 },
    }, { outMode: OUT_LINEAR, headroom: 1 }, width, height, HALF)
    const lut = halfLut()
    return { data: Float32Array.from(new Uint16Array(bytes.buffer as ArrayBuffer), (h) => lut[h]), width, height }
  }

  async readHistogramData(): Promise<HistogramData> {
    // HDR: the edited picture's linear values, nothing clamped, so the
    // histogram reaches past SDR white as far as the highlights go.
    const frame = this.last
    if (frame?.hdr.hdr && this.original) {
      const full = this.outputSize(frame.rotation)
      const scale = Math.min(1, 512 / Math.max(full.width, full.height))
      const width = Math.max(1, Math.round(full.width * scale))
      const height = Math.max(1, Math.round(full.height * scale))
      const bytes = await this.renderToBytes(frame, { outMode: OUT_LINEAR, headroom: 1 }, width, height, HALF)
      return histogramOfHdr(new Uint16Array(bytes.buffer as ArrayBuffer), width * height)
    }
    const small = await this.renderSmall(512)
    return small ? histogramOf(small.bytes, small.width * small.height) : histogramOf(new Uint8Array(0), 0)
  }

  async previewDataUrl(maxSize: number): Promise<string | null> {
    const small = await this.renderSmall(maxSize)
    if (!small) return null
    const data = new Uint8ClampedArray(small.bytes.buffer as ArrayBuffer)
    return renderToCanvas({ data, width: small.width, height: small.height, colorSpace: this.colorSpace }).toDataURL('image/jpeg', 0.6)
  }

  getImageDimensions(): { width: number; height: number } {
    return { width: this.imageWidth, height: this.imageHeight }
  }

  destroy(): void {
    this.destroyed = true
    if (this.context.getConfiguration?.()?.device === this.device) this.context.unconfigure()
    this.original?.destroy()
    this.destroyWork()
    for (const mask of this.masks) mask.destroy()
    for (const buffer of this.uniforms) buffer.destroy()
    this.whiteMask.destroy()
    this.device.destroy()
  }

  // The last frame drawn, small and in SDR (histogram, export preview).
  private async renderSmall(maxSize: number): Promise<{ bytes: Uint8Array; width: number; height: number } | null> {
    const frame = this.last
    if (!frame || !this.original) return null
    const full = this.outputSize(frame.rotation)
    const scale = Math.min(1, maxSize / Math.max(full.width, full.height))
    const width = Math.max(1, Math.round(full.width * scale))
    const height = Math.max(1, Math.round(full.height * scale))
    const bytes = await this.renderToBytes(frame, { outMode: frame.hdr.hdr ? OUT_EXTENDED : OUT_SDR, headroom: 1 }, width, height, BYTES)
    return { bytes, width, height }
  }

  private outputSize(rotation: number): { width: number; height: number } {
    const turned = steps(rotation) % 2 === 1
    return turned
      ? { width: this.imageHeight, height: this.imageWidth }
      : { width: this.imageWidth, height: this.imageHeight }
  }

  // Renders a frame into a new texture and reads it back, rows top to bottom
  // without padding.
  private async renderToBytes(
    frame: Frame,
    output: { outMode: number; headroom: number },
    width: number,
    height: number,
    format: GPUTextureFormat,
  ): Promise<Uint8Array> {
    if (!this.original) throw new Error('No image loaded')
    const device = this.device
    const bytesPerPixel = format === HALF ? 8 : 4
    const target = device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    })
    const bytesPerRow = Math.ceil((width * bytesPerPixel) / 256) * 256
    const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const encoder = device.createCommandEncoder()
    this.encodeFrame(encoder, frame, output, target.createView(), format)
    encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height])
    device.queue.submit([encoder.finish()])
    try {
      await buffer.mapAsync(GPUMapMode.READ)
      const mapped = new Uint8Array(buffer.getMappedRange())
      const rowBytes = width * bytesPerPixel
      const out = new Uint8Array(rowBytes * height)
      for (let y = 0; y < height; y++) {
        out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + rowBytes), y * rowBytes)
      }
      buffer.unmap()
      return out
    } finally {
      buffer.destroy()
      target.destroy()
    }
  }

  // Pass 1 (global adjustments) and one pass per Local Look; the last pass
  // writes `target`. Mirrors RenderPipeline.render in pipeline.ts.
  private encodeFrame(
    encoder: GPUCommandEncoder,
    frame: Frame,
    output: { outMode: number; headroom: number },
    target: GPUTextureView,
    format: GPUTextureFormat,
    keyLayer: number | null = null,
  ): void {
    const original = this.original!
    const rotation = steps(frame.rotation)
    // Linear renders (HDR exports, the histogram) are always Display P3.
    const srgbOut = this.colorSpace === 'srgb' && output.outMode < OUT_LINEAR ? 1 : 0
    const base = { rotation, hdr: frame.hdr.hdr ? 1 : 0, srgbOut, ...output }
    const composite = this.compositePipeline(format)
    let slot = 0

    if (frame.showOriginal) {
      this.draw(encoder, composite, original, this.whiteMask, null,
        { ...base, hasMask: 0, directSample: 1, finalPass: 1, sharpness: 0 }, target, slot++)
      return
    }

    const work = this.ensureWork(rotation)
    this.draw(encoder, this.adjustPipeline, original, this.whiteMask, frame.adjustments,
      { ...base, hasMask: 0, directSample: 0, finalPass: 0, sharpness: 0, showKey: keyLayer === -1 ? 1 : 0 }, work.a.createView(), slot++)

    // A selection is shown as it is there: without the looks after it.
    const sharpness = keyLayer === null ? frame.adjustments.sharpness : 0
    const layers = Math.min(this.masks.length, frame.maskLayerAdjustments.length, keyLayer === null ? Infinity : keyLayer + 1)
    if (layers === 0) {
      this.draw(encoder, composite, work.a, this.whiteMask, null,
        { ...base, hasMask: 0, directSample: 0, finalPass: 1, sharpness }, target, slot++)
      return
    }
    let source = work.a
    const pingPong = [work.b, work.a]
    for (let i = 0; i < layers; i++) {
      const isFinal = i === layers - 1
      const dest = pingPong[i % 2]
      this.draw(encoder, isFinal ? composite : this.compositePipeline(HALF), source, this.masks[i],
        frame.maskLayerAdjustments[i],
        { ...base, hasMask: 1, directSample: 0, finalPass: isFinal ? 1 : 0, sharpness, showKey: i === keyLayer ? 1 : 0 },
        isFinal ? target : dest.createView(), slot++)
      source = dest
    }
  }

  private draw(
    encoder: GPUCommandEncoder,
    pipeline: GPURenderPipeline,
    source: GPUTexture,
    mask: GPUTexture,
    layer: GlobalAdjustments | null,
    options: PassOptions,
    target: GPUTextureView,
    slot: number,
  ): void {
    // One uniform buffer per pass of a frame: queued writes land before the
    // frame's commands run, so passes can't share one.
    while (this.uniforms.length <= slot) {
      this.uniforms.push(this.device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }))
    }
    const buffer = this.uniforms[slot]
    this.device.queue.writeBuffer(buffer, 0, packParams(layer, options))
    const bindGroup = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: source.createView() },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: mask.createView() },
        { binding: 3, resource: { buffer, size: PARAMS_BYTES } },
      ],
    })
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bindGroup)
    pass.draw(3)
    pass.end()
  }

  private ensureWork(rotation: number) {
    const turned = rotation % 2 === 1
    const width = turned ? this.imageHeight : this.imageWidth
    const height = turned ? this.imageWidth : this.imageHeight
    if (this.work && this.work.width === width && this.work.height === height) return this.work
    this.destroyWork()
    const make = () => this.device.createTexture({
      size: [width, height],
      format: HALF,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    })
    this.work = { a: make(), b: make(), width, height }
    return this.work
  }

  private destroyWork(): void {
    this.work?.a.destroy()
    this.work?.b.destroy()
    this.work = null
  }
}

function steps(rotation: number): number {
  return ((Math.round(rotation / 90) % 4) + 4) % 4
}

// Params in renderer.wgsl, field by field.
function packParams(layer: GlobalAdjustments | null, o: PassOptions): ArrayBuffer {
  const buffer = new ArrayBuffer(PARAMS_BYTES)
  const i = new Int32Array(buffer)
  const f = new Float32Array(buffer)
  i[0] = o.rotation
  i[1] = o.hasMask
  i[2] = 0 // invertMask: inverted looks are inverted in their raster
  i[3] = o.directSample
  i[4] = o.finalPass
  i[5] = o.hdr
  i[6] = o.outMode
  f[7] = o.sharpness
  f[8] = o.headroom
  i[9] = o.srgbOut
  i[10] = o.showKey ?? 0
  f[12] = layer?.exposure ?? 0
  f[13] = layer?.contrast ?? 0
  f[14] = layer?.highlights ?? 0
  f[15] = layer?.shadows ?? 0
  f[16] = layer?.whites ?? 0
  f[17] = layer?.blacks ?? 0
  f[18] = layer?.temperature ?? 0
  f[19] = layer?.tint ?? 0
  f[20] = layer?.vibrance ?? 0
  f[21] = layer?.saturation ?? 0
  f[22] = layer?.shadowsHue ?? 0
  f[23] = layer?.shadowsSat ?? 0
  f[24] = layer?.midtonesHue ?? 0
  f[25] = layer?.midtonesSat ?? 0
  f[26] = layer?.highlightsHue ?? 0
  f[27] = layer?.highlightsSat ?? 0
  for (let k = 0; k < 8; k++) {
    f[28 + k] = layer?.hslHue?.[k] ?? 0
    f[36 + k] = layer?.hslSaturation?.[k] ?? 0
    f[44 + k] = layer?.hslLuminance?.[k] ?? 0
  }
  f.set(qualifierUniforms(layer?.qualifier), 52)
  return buffer
}
