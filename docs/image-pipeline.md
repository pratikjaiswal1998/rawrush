# Image pipeline

## 1. Loading and decoding

Entry point: `loadFile` in `src/components/Toolbar.tsx`. It sends the file's
bytes to `raw-worker.ts`, which returns `{data, width, height, orientation}`
where `data` is a linear-light RGBA `Float32Array`. Code paths by file type:

| Input | Path |
| --- | --- |
| `.dng` | `parseDng` (full raw decode), else embedded JPEG preview |
| JPEG, PNG, HEIC/HEIF, TIFF, WebP, AVIF, BMP, GIF, SVG | `createImageBitmap` + `OffscreenCanvas`, whatever WebKit can decode |

Non-DNG and preview images are scaled down to at most **8 megapixels**
(`MAX_PIXELS`), then converted from sRGB to linear with a 256-entry LUT
(`SRGB_TO_LINEAR_LUT`). The worker reports orientation 1 for non-DNG files (no EXIF handling of
its own; whatever `createImageBitmap` does applies). Full raw DNG decodes are **not** downscaled.

### DNG decoding (`src/raw/dng-parser.ts`)

1. Parse the TIFF header and all IFDs, including SubIFDs.
2. `findRawIfd` picks the full-resolution image: a SubIFD with
   `NewSubfileType == 0`, else the largest SubIFD, else IFD0.
3. `extractMetadata` reads size, bit depth, compression, CFA pattern, black and
   white levels, `AsShotNeutral`, `ColorMatrix1/2`, active area, tile/strip
   layout, orientation, and whether it's a linear (already demosaiced) DNG.
4. Decode by `Compression` tag:

   | Value | Format | Handling |
   | --- | --- | --- |
   | 1 | Uncompressed | `readUncompressed` |
   | 7, 34892 | Lossless JPEG (ITU-T T.81 Annex H) / lossy | `decodeLosslessJpeg`, a hand-written Huffman decoder with predictors 1–7, tiles or strips, 1 or 3 components |
   | 8, 32946 | Deflate | `readDeflateCompressed` via `DecompressionStream` |
   | anything else | e.g. JPEG XL (52546) | throws "Unsupported compression" |

5. Bayer data (single-sample, non-linear DNG) goes through `demosaic`
   (bilinear; four interior modes by CFA site, with an optimized interior loop).
6. `applyColorMatrix` converts camera RGB to sRGB: it prefers `ColorMatrix2`
   (D65), inverts it, applies the as-shot white balance with green normalized
   to 1, then XYZ→sRGB.

### ProRAW and the JPEG XL fallback

iPhone ProRAW DNGs often store the raw image as JPEG XL tiles, which step 4
doesn't support. When the raw decode throws, the worker calls
`extractEmbeddedJpeg`:

1. **Fast path** (`findPreviewFromIfds`): walk every IFD and SubIFD and take
   the largest single-strip baseline JPEG preview (`Compression` 6 or 7,
   photometric YCbCr/RGB, 3 samples, at least 10 KB, starts with `FFD8`). This
   avoids false matches inside JXL tiles, gain maps or depth/matte data.
2. **Fallback** (`scanForEmbeddedJpeg`): scan for `FFD8` … `FFD9` pairs and take
   the largest blob (at least 10 KB).
3. The JPEG is decoded like any other image (8 MP cap applies).

So a ProRAW file opens as its embedded full-size preview rather than as true
raw data: highlights and shadows have less headroom than a real raw decode.
If neither step finds a preview, the user sees "Could not decode DNG file".

> In flux: a real JPEG XL tile decoder is a possible addition. If it lands,
> this section and the compression table above need updating.

## 2. Rendering (`src/engine/pipeline.ts`)

`RenderPipeline` owns a WebGL 2 context (`alpha:false`,
`preserveDrawingBuffer:true`). Pixels are uploaded once as an `RGBA16F`
texture (`uploadImage`), and all edits are shader uniforms, so editing never
touches the source pixels (non-destructive).

Shaders (`src/engine/shaders/`):

- `adjust.glsl`: pass 1. Samples the original (with Y flip and rotation) and
  applies the global adjustment stack to an FBO.
- `composite.glsl`: pass 2+. Blends a layer's adjustments through a mask
  texture, and on the final pass converts to sRGB and sharpens.
- `layer-adjustments.glsl`: the adjustment stack, shared by both. It's
  injected into the other two at load time by replacing the marker comment
  `//INCLUDE:layer-adjustments` (`injectLayerAdjustments`).
- A single full-screen triangle vertex shader generated from `gl_VertexID`
  (no vertex buffers).

Order inside `applyLayerAdjustments` (linear in, linear out): exposure →
white balance (temperature, tint) → perceptual space → whites/blacks/
highlights/shadows → contrast around mid-gray → per-channel HSL (8 hue
channels with soft weights) → vibrance → saturation → color grading
(shadows/midtones/highlights tint) → back to linear. Sharpening is only in the
final composite pass (a 4-neighbour unsharp mask in sRGB); masks ignore
`sharpness`.

Pass structure per frame (`render`):

```
original ──adjust.glsl──▶ adjustFbo ─┐
                                      ├─ composite × N masks (ping-pong adjustFbo ↔ composeFbo)
                       mask i raster ─┘          last pass → canvas, sRGB + sharpen
```

With no masks there is one composite pass (sRGB + sharpening only). "Show
original" (before/after, hold to compare) draws the untouched texture with
`uDirectSample`. See [local-looks.md](local-looks.md) for the mask side.

Other pipeline pieces:

- **Rotation** is done in the shaders in 90° steps (`uRotation` 0–3), not by
  rotating pixels. DNG/EXIF orientation (values 6 and 8 become 90°/270°) sets
  the initial rotation in `loadFile`.
- **Histogram** (`readHistogramData`) reads back the visible canvas and
  point-samples about 256k pixels into three 256-bin arrays.
- **Full-resolution render** (`renderFullRes`) is covered in
  [export.md](export.md).
- Float render targets need `EXT_color_buffer_float`; linear filtering of
  float textures uses `OES_texture_float_linear`.
- Mask textures are `RGBA8` rather than `R8`, for GPU driver compatibility;
  the expansion buffer is reused to avoid GC churn while dragging.
