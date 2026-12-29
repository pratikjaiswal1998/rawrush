# Export

UI: `ExportDialog` (Export tab, or the sidebar section). Both paths render at
full resolution first, then encode.

## Full-resolution render

Exports and Share call the renderer's `renderFullRes` (Display P3 bytes, or
sRGB in a browser without Display P3 canvases; an HDR photo's highlights are
fitted into SDR) or `renderFullResHdr` (linear Display P3 half floats,
highlights above 1). They run the same passes as the screen (adjust, then one
composite pass per enabled Look) at the decoded image's size, turned for a 90°
or 270° rotation, with the stored mask rasters. They're not capped to 4096 px
like the screen canvas.

- **WebGPU** (`GpuPipeline`): renders into a new texture and reads it back.
- **WebGL** (`RenderPipeline`): creates a new offscreen canvas and WebGL
  context, reads the original texture back from the main context
  (`readPixels`) into it, runs the passes at the turned size, and reads the
  picture back.

The size is that of the decoded photo: up to 12 MP from the Mac app's
decoder; in a browser up to 8 MP for non-DNG sources and full size for a real
raw decode.

## HDR JPEG (gain map)

When the photo on screen is its HDR version (see
[image-pipeline.md](image-pipeline.md) §3), JPEG export shows an **HDR (gain
map)** option, on by default. It needs WebGPU and the Mac app on macOS 15 or
later.

1. `renderFullResHdr` renders the photo in HDR.
2. `encodeHdrJpeg` (`src/raw/native-decode.ts`) POSTs it to the app's
   `/__encode-hdr`. `PhotoCodec.encodeHDRJPEG` tone maps it to SDR
   (`CIToneMapHeadroom`) and writes that as a Display P3 JPEG with an ISO gain
   map that brings the HDR picture back (Core Image's `hdrImage` option).
3. The JPEG is saved like any other export. Apps that don't know gain maps
   show the tone mapped picture; Photos and other HDR-aware apps show the
   highlights.

The SDR picture must come from the HDR render, although it's darker than the
photo with HDR off. Made from the photo's SDR version, an edit that brightens
the photo clips a bright sky to white in it, and the gain map holds only
brightness, so the sky's color is lost in HDR too.

## Image export (`src/utils/file-io.ts`)

- Formats: JPEG and PNG, and WebP where the browser can write it (WebKit gives a
  PNG instead). Quality slider 10–100 (default 92); PNG ignores it.
- `encodeImage`: in the apps `/__encode` (`PhotoCodec.encode`, ImageIO) writes
  the file, in Display P3 and with the photo's details; a browser uses
  `canvas.toBlob`, which drops them. `downloadBlob` clicks a temporary
  `<a download>` (an HDR JPEG goes straight to `downloadBlob`). The file
  name is `<original base name>_v1.<ext>`; video exports are named the same
  way. In the Mac app the save panel offers the first `_vN` not already in the
  folder (`_v2` if `_v1` exists, and so on; `freeVersion` in `main.swift`). A
  browser saves `_v1` and renames duplicates itself.
- A rough size estimate is shown in the dialog.
- In the Mac app, the download is intercepted by the Swift `WKDownloadDelegate`,
  which shows an `NSSavePanel` (folder: Pictures, name: the next free version). The user has
  already confirmed overwrite, so the existing file is removed first.

## Photo details (`PhotoDetails` in `apple/Shared/PhotoCodec.swift`)

The apps' JPEG and PNG files keep the original's capture date, camera, lens,
exposure, location, caption and credit. The app reads them when it decodes the
photo and answers an id for them (`X-Details`), which the page sends along with
that photo's exports. Left out: what describes the original file (size,
orientation, colors) and the camera maker's own notes (its gain map, its Live
Photo). The app keeps the details of the last 8 photos decoded, in memory.

## Share (`src/utils/share.ts`, the apps only)

The toolbar's Share button opens the macOS share menu (AirDrop, Messages,
Mail, Notes, Photos and the rest), like Share in Photos or Preview.

1. `sharePhoto` renders the photo with its edits at full size, as for an
   export, and encodes a JPEG (quality 92): with an HDR gain map when the
   photo on screen is HDR and the app can write one, else SDR.
2. It POSTs the JPEG to the app's `/__share?name=<photo>.jpg&x=&y=&w=&h=`,
   with the button's rect in CSS pixels.
3. `ShareFiles.save` writes it to the temporary folder `RawRush Share`, one
   subfolder per share, emptied at the next launch. The window controller
   shows an `NSSharingServicePicker` for that file under the button.

A 12 MP photo takes about 0.2 s from the click to the menu.

**All liked photos** (`shareLiked`): with other photos liked, Share asks whether
to send this one or all of them. They're made one at a time on a renderer of
their own, so the open photo stays as it is: `likeFile` lends the page the file,
it's decoded, and its saved edits and Local Looks are applied. Each JPEG is
POSTed with `&batch=<number>` (saved only; a second photo of the same name becomes
`<name> 2.jpg`), then `/__share?batch=<number>&show=1` opens the menu with all of
them. Photos that are gone or won't open are named, and the rest can still be
shared. On iPhone the screen stays on while they're prepared.

## Video export (`src/utils/video-export.ts`)

Turns the still into a short clip, for reels or stories.

- Aspects: 9:16 (1080×1920), 4:5 (1080×1350), 1:1 (1080×1080). If the source
  has at least 1.8× the pixels, the target scales by 1.33 (e.g. 1440 wide).
- Duration 3–10 s (default 3). Optional blurred background fills the letterbox
  area (`composeReelFrame`); off gives black. The blur is done on the pixels of
  a small canvas (`blurredCover`), since WebKit has no canvas `filter`.
- In the iPhone app these options are folded under "Make a video", below
  "Save photo".
- The frame preview (`VideoFramer`) sets a `Framing` (`src/utils/video-framing.ts`):
  zoom (1 = whole photo) and the photo's offset. `placePhoto` turns it into the
  photo's rect for the preview, the browser's canvas and the app alike. One
  pointer drags, two pinch; a trackpad pinch is a WebKit gesture event or
  ctrl + wheel, and two-finger scrolling moves an enlarged photo.
- Formats in the apps (`VideoCodec`): Dolby Vision (HDR photos), H.265, H.264.
- **In the apps** (`__rawRushApp.video`) the page POSTs the full-size render to
  `/__encode-video` and `VideoEncoder` (`apple/Shared/VideoEncoder.swift`)
  composes the frame with Core Image and encodes 30 fps H.265 in an MP4 with
  AVAssetWriter. An HDR photo is rendered linear with highlights fitted into
  HLG's range (`VIDEO_HEADROOM`, 4.9 × SDR white) and becomes 10-bit HLG
  BT.2020; VideoToolbox adds the Dolby Vision metadata (profile 8.4). H.265
  and H.264 are 8-bit BT.709; an HDR photo is tone mapped for them.
- **In a browser** the rest of this list applies.
- Pipeline: draw the composed frame on a canvas, `captureStream(24)`, record with
  `MediaRecorder` at 20 Mbps, redrawing every animation frame so the stream
  keeps advancing. Chunks every 100 ms.
- Codec preference (`pickRecorderMime`): H.264 High/Main in MP4 → VP9 WebM →
  baseline H.264 → VP8 WebM. The first supported wins; the extension follows
  (`.mp4` or `.webm`). If none is supported it errors. The recording runs in
  real time, so a 10 s clip takes 10 s.
- Saved through the same download path as images.

## Not covered

No batch export, no resize option for images. A browser's exports have no
details (EXIF). Only the HDR JPEG and Dolby Vision video carry HDR.
