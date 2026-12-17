export function createFloatTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  data: Float32Array | Uint16Array | null,
): WebGLTexture {
  const tex = gl.createTexture()
  if (!tex) throw new Error('Failed to create texture')

  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)

  if (!gl.getExtension('EXT_color_buffer_float')) {
    console.warn('EXT_color_buffer_float not available')
  }

  // RGBA (w*h*4): Float32Array, or half floats from the Mac app's decoder
  const type = data instanceof Uint16Array ? gl.HALF_FLOAT : gl.FLOAT
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, type, data)

  return tex
}

export function createEmptyTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): WebGLTexture {
  return createFloatTexture(gl, width, height, null)
}

// Expand single-channel mask data to RGBA for maximum GPU compatibility.
// R8 textures have known driver bugs on some mobile GPUs (Mali, Adreno)
// where normalized reads fail for 0/255 boundary values.
// The RGBA staging buffer is reused across uploads: mask drags re-upload
// every frame, and a fresh 32 MB allocation per upload (8 MP image) churns
// the GC. texImage2D copies synchronously, so reuse is safe.
let rgbaScratch: Uint8Array | null = null

function expandMaskToRGBA(data: Uint8Array | null, size: number): Uint8Array {
  if (!rgbaScratch || rgbaScratch.length !== size * 4) {
    rgbaScratch = new Uint8Array(size * 4)
  } else if (!data) {
    rgbaScratch.fill(0)
  }
  const rgba = rgbaScratch
  if (data) {
    for (let i = 0; i < size; i++) {
      const v = data[i]
      const j = i * 4
      rgba[j] = v
      rgba[j + 1] = v
      rgba[j + 2] = v
      rgba[j + 3] = 255
    }
  }
  return rgba
}

export function createMaskTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  data: Uint8Array | null,
): WebGLTexture {
  const tex = gl.createTexture()
  if (!tex) throw new Error('Failed to create texture')

  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)

  // Use RGBA8 instead of R8 for universal GPU compatibility
  const rgba = expandMaskToRGBA(data, width * height)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)

  return tex
}

export function updateMaskTexture(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  width: number,
  height: number,
  data: Uint8Array,
): void {
  gl.bindTexture(gl.TEXTURE_2D, texture)
  // Use full texImage2D (not texSubImage2D) for better mobile GPU compatibility
  const rgba = expandMaskToRGBA(data, width * height)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba)
}

export interface Framebuffer {
  fbo: WebGLFramebuffer
  texture: WebGLTexture
}

export function createFramebuffer(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): Framebuffer {
  const texture = createEmptyTexture(gl, width, height)
  const fbo = gl.createFramebuffer()
  if (!fbo) throw new Error('Failed to create framebuffer')

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`Framebuffer not complete: ${status}`)
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null)

  return { fbo, texture }
}

// A 1×1 opaque white mask. With CLAMP_TO_EDGE + LINEAR it samples as 1.0
// everywhere, exactly like a full-size all-white mask, without allocating
// and uploading width×height×4 bytes.
export function createWhiteMaskTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture()
  if (!tex) throw new Error('Failed to create texture')
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))
  return tex
}
