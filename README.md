# RawRush

![RawRush: the essential photo viewer and editor for Mac](assets/rawrush-hero.jpg)

**The essential photo viewer and editor for Mac.** Open a photo, flip through
its whole folder with the arrow keys, fix it in seconds, and save it as a photo
or a video. No catalog to import into, no fuss.

RawRush opens iPhone ProRAW and every camera RAW macOS supports, HEIC, JPEG,
AVIF, JPEG XL, PNG, TIFF, OpenEXR and more, in HDR on an HDR display. It's built on the
[RAW Editor](https://github.com/pratikjaiswal1998/raw-editor) web app's React
editor, wrapped in a small native Swift app that decodes photos with macOS.

## Headline features

### Local Looks

Give one part of the photo its own look: brighten a face, deepen a sky, warm up
a corner. Drop a rectangle, ellipse, linear or radial gradient on the area,
drag it into place, and set its own exposure, contrast and color. Feather,
rotate or invert any look.

### Browse your folders, keep your edits

Open a photo from Finder and it fills the window, like a photo viewer: HDR,
Share and nothing else in the way. Press **Edit** when you want the tools, and
**View** to put them away again. Step through every photo in its folder with
the arrow keys, in Finder's order. Every photo you edit keeps its edits, however you open it
again (arrow keys, Finder or the Open button), so you can flip away and pick up
where you left off. Edits are saved as one small file per photo in
**Documents › RawRush saves**, so they're easy to find and back up.

### Copy a look, or save it as a preset

Right-click (or two-finger click) a photo for Copy Settings and Paste
Settings: copy one photo's look and paste it onto the next, or press ⌘C and
⌘V. Save Settings as Preset… keeps a look under a name for any photo later;
presets are small files in **Documents › RawRush presets**.

### Save it your way, photo or video

Pick JPEG or PNG with one click and a quality slider, or save the photo as
a short video in 9:16, 4:5, 1:1 or its own shape, ready to post as a reel or
story: drag and pinch the photo to place it in the frame. Videos are Dolby
Vision HDR, H.265 or H.264. Exports keep the photo's Display P3 colors and its
details (date, camera, lens, location). Or press
Share to send the edited photo with AirDrop, Messages or Mail, or add it to
Photos, straight from the Mac's share menu.

### HDR

iPhone ProRAW and camera RAWs, photos with a gain map (iPhone HEIC and JPEG,
AVIF, JPEG XL), PQ and HLG photos, and float photos (OpenEXR, 32-bit TIFF) show
their bright highlights on an HDR display, like the MacBook Pro's screen, and keep them
through every edit. The HDR button turns it on or off, and a badge on the photo
says whether you're seeing HDR or SDR. Save an HDR JPEG with a gain map:
Photos and other HDR-aware apps show its highlights, and every other app shows
a normal JPEG.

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
- Non-destructive editing, with Undo and Redo for every step
- Display P3 color, on screen and in exports
- GPU processing (WebGPU, or WebGL 2 where WebGPU is missing)
- Photos decoded by macOS: iPhone ProRAW's real raw data (JPEG XL compressed
  too), every camera RAW macOS knows, color-managed HEIC, JPEG, AVIF, JPEG XL,
  16-bit PNG and TIFF, OpenEXR, PSD and more
- Zoom in on any spot: pinch on the trackpad or turn the mouse wheel over it,
  then move the photo with two fingers or by dragging it. ⌘+ / ⌘− / ⌘0 zoom and
  fit it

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
- Export to JPEG or PNG with quality control
- Recent files with saved edit settings

## iPhone and iPad (in development)

An iPhone and iPad version (iOS 18 or later) is in development, in the same
repo so it stays in step with the Mac app: the same editor, with photos opened
from Photos (ProRAW stays RAW, HDR stays HDR) or Files, and the share sheet to
save or send. Hold the photo to see the original, double-tap to zoom, and use
the ⋯ button to copy, paste or save a look. Color Grading is one wheel there:
pull its dots toward the colors you want in the shadows, midtones and
highlights. There's no download for it yet; build it from
`ios/RawRush.xcodeproj` in Xcode. See [docs/ios-app.md](docs/ios-app.md).

## Privacy

Everything runs on your Mac, iPhone or iPad. No images are uploaded anywhere. The Mac app never stores your photos: only each photo's edit settings are saved, as small files in Documents › RawRush saves. The iPhone app also keeps private copies of recently opened photos, so Recent can open them again.

Exported and shared photos keep the original's details, including where it was taken if the photo has that.

## Contributors

- [Pratik Jaiswal](https://github.com/pratikjaiswal1998)
- [Stomya](https://github.com/Stomya): liking, deleting, renaming, sorting and duplicating photos

## Tech Stack

- React 19 + TypeScript + Vite
- WebGPU with WGSL shaders (HDR), WebGL 2 with GLSL shaders as the fallback
- Core Image in the Swift wrapper for decoding photos and writing HDR JPEGs
- Zustand for state management
- Web Workers for off-thread image decoding and mask rasterization
- Swift + WKWebView native wrapper (`macos/`)

## Building

```bash
npm ci
./macos/build-app.sh --install   # builds dist/, the app bundle and icon, installs to /Applications
./macos/build-app.sh --dmg       # also packages macos/build/RawRush-<version>.dmg for a release
```

For the iPhone app, open `ios/RawRush.xcodeproj` in Xcode and press Run (it
builds the web editor itself). Swift shared by both apps is in `apple/Shared/`.

The app's version (`MAC_VERSION`, `MAC_BUILD`) lives in `macos/build-app.sh`.
Releases are tagged `vX.Y.Z`.
