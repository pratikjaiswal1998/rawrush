# RawRush

![RawRush: the essential photo viewer and editor for Mac](assets/rawrush-hero.jpg)

**The essential photo viewer and editor for Mac.** Open a photo, flip through
its whole folder with the arrow keys, fix it in seconds, and save it as a photo
or a video. No catalog to import into, no fuss.

RawRush opens iPhone ProRAW and other DNGs, HEIC, JPEG, PNG, TIFF and more. It's
built on the [RAW Editor](https://github.com/pratikjaiswal1998/raw-editor) web
app's React + WebGL 2 editor, wrapped in a small native Swift app.

## Headline features

### Local Looks

Give one part of the photo its own look: brighten a face, deepen a sky, warm up
a corner. Drop a rectangle, ellipse, linear or radial gradient on the area,
drag it into place, and set its own exposure, contrast and color. Feather,
rotate or invert any look.

### Browse your folders, keep your edits

Open one photo and step through every photo in its folder with the arrow keys,
in Finder's order. Every photo you edit keeps its edits, however you open it
again (arrow keys, Finder or the Open button), so you can flip away and pick up
where you left off. Edits are saved as one small file per photo in
**Documents › RawRush saves**, so they're easy to find and back up.

### Save it your way, photo or video

Pick JPEG, PNG or WebP with one click and a quality slider, or save the photo as
a short video in 9:16, 4:5 or 1:1, ready to post as a reel or story.

## Install

Download `RawRush-<version>.dmg` from
[Releases](https://github.com/pratikjaiswal1998/rawrush/releases), open it and
drag **RawRush** to **Applications**. The app isn't notarized by Apple yet, so
macOS blocks the first launch: open **System Settings › Privacy & Security** and
click **Open Anyway** next to RawRush.

Requires an Apple Silicon Mac with macOS 14 or later. Changes are listed in
[CHANGELOG.md](CHANGELOG.md).

## Everything else

- Open files from the Open button, File › Open… (⌘O) or "Open With" in Finder
- Non-destructive editing with full undo/redo history
- WebGL 2 GPU-accelerated processing
- Trackpad pinch zoom, ⌘+ / ⌘− / ⌘0 to zoom or fit the photo

### Adjustments

- Exposure, Contrast, Highlights, Shadows, Whites, Blacks
- White Balance (Temperature & Tint)
- Vibrance & Saturation
- HSL (Hue, Saturation, Luminance) per 8 color channels
- Color Grading with shadow/midtone/highlight color wheels
- Sharpening

### Local Looks (masks)

- Rectangle, Ellipse, Linear Gradient, Radial Gradient shapes
- Per-mask local adjustments (exposure, contrast, color, etc.)
- Mask inversion, feathering, rotation
- Interactive drag handles for positioning and resizing

### Other

- Live histogram
- Image rotation
- Before/after comparison (long press)
- Export to JPEG, PNG or WebP with quality control
- Recent files with saved edit settings

## Privacy

Everything runs on your Mac. No images are uploaded anywhere. The app never stores your photos: only each photo's edit settings are saved, as small files in Documents › RawRush saves.

## Tech Stack

- React 19 + TypeScript + Vite
- WebGL 2 with GLSL shaders (2-pass rendering pipeline)
- Zustand for state management
- Web Workers for off-thread image decoding and mask rasterization
- Swift + WKWebView native wrapper (`macos/`)

## Building

```bash
npm ci
./macos/build-app.sh --install   # builds dist/, the app bundle and icon, installs to /Applications
./macos/build-app.sh --dmg       # also packages macos/build/RawRush-<version>.dmg for a release
```

The app's version (`MAC_VERSION`, `MAC_BUILD`) lives in `macos/build-app.sh`.
Releases are tagged `vX.Y.Z`.
