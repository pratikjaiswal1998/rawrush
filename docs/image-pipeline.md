# Image pipeline

## 1. Loading and decoding

Entry point: `decodePhoto` in `src/raw/decode-photo.ts`, used by `loadFile`
(`Toolbar.tsx`) and Recent (`RecentDropdown.tsx`). It returns `{data, width,
height, orientation, hdrAvailable, hdr, peak}`, where `data` is linear-light
RGBA (`ImagePixels`: half floats in a `Uint16Array` from the Mac app, a
`Float32Array` from the page's own decoders).

### In the Mac app: macOS decodes (`PhotoCodec` in `apple/Shared/PhotoCodec.swift`, also used by the iPhone app)

`decodeNatively` (`src/raw/native-decode.ts`) POSTs to `/__decode` and gets
RGBA half floats in linear extended sRGB: 1.0 is SDR white, HDR highlights go
above it, and colors outside sRGB (Display P3 ones, as in iPhone photos) go
below 0 or above 1. The answer's `X-Details` is an id for the photo's details
(capture date, camera, location…), which its exports send back; see
[export.md](export.md). A photo the app
served from disk (Finder, Open, arrow keys) is decoded from disk by its token
(`?src=<token>`); any other file sends its bytes.

| Input | Path |
| --- | --- |
| RAW: DNG including ProRAW with JPEG XL tiles, and the camera RAWs macOS supports (CR2, CR3, NEF, ARW, RAF, ORF, RW2, PEF, 3FR, IIQ and more) | `CIRAWFilter`, the real raw data, never the embedded preview. Orientation is reported and applied by the editor as an editable rotation, as for DNGs below |
| JPEG, HEIC/HEIF, AVIF, JPEG XL, PNG, TIFF (8/16-bit and float), OpenEXR, Radiance HDR, PSD, JPEG 2000, WebP and the rest | `CIImage(data:)`, color-managed, orientation applied |

The type comes from the file's bytes (`CGImageSourceGetType`), so a misnamed
file still opens; the name is the fallback and the RAW hint. The list of
extensions the app offers is `PhotoFormats` in `apple/Shared/PhotoCodec.swift` and
`src/utils/photo-formats.ts` (a browser offers only what it can decode).

Photos are scaled to at most 4032 × 3024 pixels (12 MP), so a 48 MP ProRAW
opens at exactly half size. A photo has an HDR version when it is:

| Source | HDR decode | Example |
| --- | --- | --- |
| A RAW | `extendedDynamicRangeAmount = 1` | iPhone ProRAW, any camera RAW |
| A gain map (Apple's or ISO 21496-1) | `expandToHDR` | iPhone HEIC/JPEG, gain-map AVIF and JPEG XL, RawRush's own HDR JPEGs |
| A PQ or HLG photo | decodes above 1 by itself | HDR AVIF, HEIC, JPEG XL, 16-bit PNG/TIFF |
| A float photo with highlights above white (peak luminance > 1) | decodes above 1 by itself | OpenEXR, Radiance `.hdr`, 16/32-bit float TIFF |

An integer photo without PQ/HLG is never HDR, even if wide-gamut colors put a
channel above 1 in sRGB (hence luminance, not the brightest channel, for float
photos). With HDR off, RAWs and gain maps decode as SDR; PQ, HLG and float
photos are tone mapped to SDR white with `CIToneMapHeadroom` (macOS 15+,
clipped on 14). If macOS can't decode a file, the page's own decoders take
over.

### In a browser, or as the fallback: the page's decoders

`raw-worker.ts` takes the file's bytes and returns `{data, width, height,
orientation}` with `data` a linear-light RGBA `Float32Array`. Code paths by
file type:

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

So on this path a ProRAW file opens as its embedded full-size preview rather
than as true raw data: highlights and shadows have less headroom than a real
raw decode. If neither step finds a preview, the user sees "Could not decode
DNG file". (The Mac app decodes ProRAW with macOS instead, above.)

## 2. Rendering

There are two renderers behind one interface (`Renderer` in
`src/engine/renderer.ts`). `createRenderer` picks WebGPU when the browser has
it (the Mac app does), else WebGL 2; `localStorage['rawrush-renderer'] =
'webgl'` forces WebGL for testing. Both upload the pixels once as an RGBA
half-float texture, and all edits are shader uniforms, so editing never
touches the source pixels (non-destructive). The two give the same picture:
on SDR photos their output differs by at most 1/255.

- **`GpuPipeline`** (`src/engine/gpu-pipeline.ts`, WGSL in
  `shaders/renderer.wgsl`, a line-for-line port of the GLSL below). The only
  one that can show HDR (§3). Intermediates are at the turned (rotated) size.
- **`RenderPipeline`** (`src/engine/pipeline.ts`), a WebGL 2 context
  (`alpha:false`, `preserveDrawingBuffer:true`). SDR only. The rest of this
  section describes its GLSL; the WGSL has the same passes.

Shaders (`src/engine/shaders/`):

- `adjust.glsl`: pass 1. Samples the original (with Y flip and rotation) and
  applies the global adjustment stack to an FBO.
- `composite.glsl`: pass 2+. Blends a layer's adjustments through a mask
  texture, and on the final pass encodes (P3) and sharpens.
- `layer-adjustments.glsl`: the adjustment stack, shared by both. It's
  injected into the other two at load time by replacing the marker comment
  `//INCLUDE:layer-adjustments` (`injectLayerAdjustments`).
- A single full-screen triangle vertex shader generated from `gl_VertexID`
  (no vertex buffers).

**Colors.** The shaders work in linear Display P3. Their first step turns the
photo's linear extended sRGB into it (`toP3`, which clips what's outside even
P3); the last one encodes with the curve sRGB and Display P3 share, onto a
Display P3 canvas (`canvasColorSpace` in `src/engine/color-space.ts`: the 2D,
WebGL and WebGPU canvases alike). A browser without Display P3 canvases gets
sRGB ones, and the last step converts and clips. Nothing in between may assume
sRGB: luminance weights, for one, are P3's (`LUMA`).

Order inside `applyLayerAdjustments` (linear in, linear out): exposure →
white balance (temperature, tint) → perceptual space → whites/blacks/
highlights/shadows → contrast around mid-gray → per-channel HSL (8 hue
channels with soft weights) → vibrance → saturation → color grading
(shadows/midtones/highlights tint) → back to linear. Sharpening is only in the
final composite pass (a 4-neighbour unsharp mask on encoded values); masks ignore
`sharpness`.

**Qualifier** (`adjustments.qualifier`, `src/engine/qualifier.ts`): one selected
color per layer (the photo, and each Local Look within its area), with its own
hue, saturation and luminance, applied right after the HSL step. `qualifierKey`
in the shaders measures the color that comes *into* the layer, so the layer's
other sliders don't change the selection. The change is blended in by the key,
and only its hue shift is done in HSL (a darker pastel would turn vivid there).
The picker (`PickOverlay`) reads those same input colors with
`Renderer.readLayerInput`. Showing the selection (`keyLayer` of `render`) only
affects the picture on screen, never exports, the histogram or saves
(on the WebGL fallback, the histogram and export preview do show it).

Pass structure per frame (`render`):

```
original ──adjust.glsl──▶ adjustFbo ─┐
                                      ├─ composite × N masks (ping-pong adjustFbo ↔ composeFbo)
                       mask i raster ─┘          last pass → canvas, encode + sharpen
```

With no masks there is one composite pass (encoding + sharpening only). "Show
original" (before/after, hold to compare) draws the untouched texture with
`uDirectSample`. See [local-looks.md](local-looks.md) for the mask side.

Other pipeline pieces:

- **Rotation** is done in the shaders in 90° steps (`uRotation` 0–3), not by
  rotating pixels. DNG/EXIF orientation (values 6 and 8 become 90°/270°) sets
  the initial rotation in `loadFile`.
- **Histogram** (`readHistogramData`, async) renders the last frame small (or,
  in WebGL, reads back the visible canvas) and point-samples about 256k pixels
  into three 256-bin arrays. HDR highlights count as white.
- **Full-resolution render** (`renderFullRes`) is covered in
  [export.md](export.md).
- Float render targets need `EXT_color_buffer_float`; linear filtering of
  float textures uses `OES_texture_float_linear`.
- Mask textures are `RGBA8` rather than `R8`, for GPU driver compatibility;
  the expansion buffer is reused to avoid GC churn while dragging.

## 3. HDR

HDR needs the Mac app (for the decode) and WebGPU (for the display).

- **State** (`src/state/hdr-store.ts`). `pref` is `auto`, `on` or `off`
  (`localStorage['rawrush-hdr']`, the toolbar's HDR button sets on or off).
  `screenHeadroom` is how far above SDR white the window's screen can go: the
  app sends its *potential* EDR headroom (`window.__rawRushScreenInfo` at
  load, then a `rawrush-screen` event when the window changes screens or
  display settings change). It is 1 on an SDR display, or on an HDR one with
  High Dynamic Range off in System Settings › Displays. `wantHdr` is true
  when the renderer can show HDR and `pref` is on, or `auto` on a screen with
  headroom above 1. `available`, `decoded` and `peak` describe the photo on
  screen.
- **Switching** (`redecodeForHdr` in `decode-photo.ts`, queued behind any
  photo loads in `Toolbar.tsx`). When `wantHdr` changes, the photo on screen
  is decoded again in its other version and swapped in with `swapImage`,
  which keeps edits, history and view. A ProRAW switch takes about half a
  second.
- **Shaders.** An HDR photo keeps values above 1 through every step: where
  SDR clamps to 0–1 it only clamps at 0, and the HSL step works on the color
  divided by its peak and scales back. SDR photos render exactly as before.
- **Display.** In HDR the WebGPU canvas is `rgba16float` with
  `toneMapping: {mode: 'extended'}`, and the last pass writes extended P3,
  fitted to the screen's headroom with a soft shoulder from 80% of it
  (`fitHeadroom`). On an SDR screen an HDR photo is fitted into SDR the same
  way.
- **Badge.** The top-left of the photo says HDR or SDR, and "SDR display" when
  an HDR photo is on a screen that can't show it. Its tooltip says why.
- **Export.** See [export.md](export.md): an HDR JPEG with a gain map, or an
  SDR file with the highlights fitted into SDR.
