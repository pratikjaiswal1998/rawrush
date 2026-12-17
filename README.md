# RAW Editor for Mac

A native macOS app for editing RAW photos (iPhone ProRAW and other DNGs, HEIC,
JPEG and more), inspired by Adobe Lightroom Classic. It's built on the
[RAW Editor](https://github.com/pratikjaiswal1998/raw-editor) web app's React +
WebGL 2 editor, wrapped in a small Swift app.

## Install

Download `RAW-Editor-<version>.dmg` from
[Releases](https://github.com/pratikjaiswal1998/raw-editor-mac/releases), open
it and drag **RAW Editor** to **Applications**. The app isn't notarized by Apple
yet, so macOS blocks the first launch: open **System Settings › Privacy &
Security** and click **Open Anyway** next to RAW Editor.

Requires an Apple Silicon Mac with macOS 14 or later. Changes are listed in
[CHANGELOG.md](CHANGELOG.md).

## Features

- Open DNG, JPEG, PNG, TIFF, HEIC, WebP, AVIF, BMP, GIF, and SVG files, from
  the Open button, File › Open… (⌘O) or "Open With" in Finder
- Arrow keys step to the previous/next photo in the photo's folder; each photo
  keeps its own edits
- Non-destructive editing with full undo/redo history
- WebGL 2 GPU-accelerated processing pipeline
- Trackpad pinch zoom, ⌘+ / ⌘− / ⌘0 to zoom or fit the photo

### Adjustments

- Exposure, Contrast, Highlights, Shadows, Whites, Blacks
- White Balance (Temperature & Tint)
- Vibrance & Saturation
- HSL (Hue, Saturation, Luminance) per 8 color channels
- Color Grading with shadow/midtone/highlight color wheels
- Sharpening

### Masks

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

Everything runs on your Mac. No images are uploaded anywhere. The app never stores your photos — only edit settings are saved locally.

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
./macos/build-app.sh --dmg       # also packages macos/build/RAW-Editor-<version>.dmg for a release
```

The app's version (`MAC_VERSION`, `MAC_BUILD`) lives in `macos/build-app.sh`.
Releases are tagged `vX.Y.Z`.
