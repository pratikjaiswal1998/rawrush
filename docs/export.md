# Export

UI: `ExportDialog` (Export tab, or the sidebar section). Both paths render at
full resolution first, then encode.

## Full-resolution render

`RenderPipeline.renderFullRes(adjustments, maskLayerAdjustments, rotation)`:

1. Creates a **new offscreen canvas and WebGL context** at the image's native
   size.
2. Reads the original float texture back from the main context
   (`readPixels`, `RGBA/FLOAT`) and uploads it into the new context.
3. Runs the same two-stage pipeline (adjust, then one composite pass per
   enabled Look, last to the canvas) using the stored mask rasters.
4. Returns the canvas (`preserveDrawingBuffer`), then frees all intermediates.

The result matches the on-screen render but is not capped to 4096 px like the
preview canvas. It is as large as the decoded image (≤ 8 MP for non-DNG
sources; full size for a real raw decode).

## Image export (`src/utils/file-io.ts`)

- Formats: JPEG, PNG, WebP. Quality slider 10–100 (default 92); PNG ignores it.
- `canvasToBlob` uses `canvas.toBlob`; `downloadBlob` clicks a temporary
  `<a download>`. The file name is `<original base name>_<timestamp>.<ext>`.
- A rough size estimate is shown in the dialog.
- In the Mac app, the download is intercepted by the Swift `WKDownloadDelegate`,
  which shows an `NSSavePanel` (default folder: Pictures). The user has
  already confirmed overwrite, so the existing file is removed first.

## Video export (`src/utils/video-export.ts`)

Turns the still into a short clip, for reels or stories.

- Aspects: 9:16 (1080×1920), 4:5 (1080×1350), 1:1 (1080×1080). If the source
  has at least 1.8× the pixels, the target scales by 1.33 (e.g. 1440 wide).
- Duration 3–10 s (default 3). Optional blurred background fills the letterbox
  area (`composeReelFrame`); off gives black.
- Pipeline: draw a composed frame on a canvas, `captureStream(24)`, record with
  `MediaRecorder` at 20 Mbps, redrawing every animation frame so the stream
  keeps advancing. Chunks every 100 ms.
- Codec preference (`pickRecorderMime`): H.264 High/Main in MP4 → VP9 WebM →
  baseline H.264 → VP8 WebM. The first supported wins; the extension follows
  (`.mp4` or `.webm`). If none is supported it errors. The recording runs in
  real time, so a 10 s clip takes 10 s.
- Saved through the same download path as images.

## Not covered

No metadata/EXIF writing, no color profile embedding, no batch export, no
resize option for images. Exports are sRGB.
