# Architecture

## Layers

```
┌───────────────────────────── RawRush.app ─────────────────────────────┐
│ Swift wrapper (macos/main.swift)                                      │
│  NSWindow + WKWebView · menus · open/save panels · FolderBrowser      │
│  custom URL scheme  rawedit://app/raw-editor/…  serves dist/,         │
│  /__decode and /__encode-hdr (PhotoCodec: Core Image)                 │
│            ▲ evaluateJavaScript            │ postMessage(±1)          │
│            │ __rawEditorOpenURL, zoom      ▼ rawEditorBrowse          │
│ ┌─────────────────────── web app (src/) ──────────────────────────┐   │
│ │ React 19 UI ── Zustand stores ── GpuPipeline (WebGPU, HDR)       │   │
│ │                                  or RenderPipeline (WebGL 2)     │   │
│ │ Web Workers: raw-worker (decode), mask-worker (rasterize)        │   │
│ └──────────────────────────────────────────────────────────────────┘   │
└───────────────────────────────────────────────────────────────────────┘
```

The editor is an ordinary web app (Vite build to `dist/`). It also still
builds as a PWA (`vite-plugin-pwa`), but the Mac app is the product: the
bundle copies `dist/` into `Contents/Resources/web` and drops the service
worker files. All processing is local; nothing is uploaded.

## Repo layout

| Path | Role |
| --- | --- |
| `src/components/` | UI: `Editor` (layout, shortcuts, arrow-key hook, autosave), `Toolbar` (Open, file loading, HDR button), `Canvas` (renderer canvas, zoom/pan, mask worker wiring, HDR/SDR badge), `EditTools` (Undo, Redo, Rotate, Histogram and, on a touch screen, the ⋯ menu: in the toolbar, or on top of the bottom panel where the window is narrower than 768 px), panels (`AdjustmentPanel`, `ColorGradingPanel`, `GradingWheel`, `MaskPanel`, `ExportDialog`), `MaskOverlay` (drag handles), `Histogram`, `Recent*` |
| `src/state/` | Zustand stores: `editor-store.ts` (the edit), `hdr-store.ts` (HDR setting, screen, photo), `mode-store.ts` (photo viewer or editor); types (`GlobalAdjustments`, history) |
| `src/raw/` | `decode-photo.ts` (which decoder), `native-decode.ts` (the Mac app's decoder and HDR JPEG writer); DNG/TIFF parsing, lossless JPEG decode, demosaic, color matrix, `raw-worker.ts` |
| `src/engine/` | `Renderer` interface and `createRenderer`; `GpuPipeline` (WebGPU, WGSL in `shaders/renderer.wgsl`) and `RenderPipeline` (WebGL 2, GLSL in `shaders/`); shader compile and texture helpers |
| `src/masks/` | Local Looks types, rasterizer (`shapes.ts`), `mask-worker.ts` |
| `src/utils/` | `file-io` (file input, encode, download), `video-export`, `share` (the Mac share menu), `recent-files` (saved edits: files via the Mac app, IndexedDB in a browser), `recent-edits` |
| `macos/` | `main.swift` wrapper, `Info.plist`, `make-icon.swift`, `build-app.sh` |
| `apple/Shared/` | Swift shared by the Mac and iPhone apps: `WebAppServer.swift` (scheme handler), `PhotoCodec.swift` (decode/encode, formats, share files), `SavedFiles.swift` (the JSON files for edits and presets) |
| `ios/` | The iPhone/iPad app: `RawRush.xcodeproj` and `RawRush/` (see [ios-app.md](ios-app.md)) |

## State

`useEditorStore` (Zustand, `src/state/editor-store.ts`) holds:

- the decoded image: `originalImage` (`ImagePixels`: linear RGBA, w×h×4, half
  floats in a `Uint16Array` from the Mac app or a `Float32Array`), size,
  `fileName`, `fileSize`. `swapImage` replaces only the pixels (the HDR switch);
- `adjustments` (`GlobalAdjustments`: exposure, contrast, highlights, shadows,
  whites, blacks, temperature, tint, vibrance, saturation, 8-channel HSL,
  shadow/mid/highlight color grading, sharpness);
- `masks` (Local Looks) and `activeMaskId`; `rotation` (0/90/180/270);
- UI state (tab, zoom/pan, histogram, before/after, loading). Pan is a part of
  the photo's own size, so the same part of it stays in view when the window or
  the panels change size;
- undo history: `past` and `future`, up to 50 steps of
  `{adjustments, masks, rotation}`. Every change to those goes through `edit`,
  which records what they were before the step's first change. `Editor` starts
  a new step at every press and key (`startUndoStep`), so a slider's whole drag
  is one Undo; changes made with one click (rotate, reset, adding a look) are
  always a step of their own (`editStep`).

The `persist` middleware writes only the settings (not pixels) to
`sessionStorage` under `raw-editor-session`, so a reload keeps the edit. The
iPhone app then opens the photo again by itself ([ios-app.md](ios-app.md));
elsewhere the page asks for the file. `merge` fills in newer fields from
defaults so old saves still load.

## Threads

- **Main thread:** React, rendering (WebGPU or WebGL), export encoding.
- **Mac app, `PhotoCodec` queue:** decoding photos and writing HDR JPEGs
  with Core Image, off the app's main thread.
- **`raw-worker`:** file bytes in, linear float pixels out (transferred, no
  copy). One shared worker with a 30 s timeout; on failure `Toolbar` falls
  back to decoding on the main thread via `createImageBitmap`.
- **`mask-worker`:** shape in, 8-bit raster out. `Canvas` coalesces requests
  so only the newest payload waits while one is in flight.

## Naming leftovers

The app was renamed from RAW Editor, and some internal names were kept
because changing them would break saved data or wiring. Don't rename these
casually:

| Name | Where | Why it matters |
| --- | --- | --- |
| `base: '/raw-editor/'` | `vite.config.ts`, `basePath` in `apple/Shared/WebAppServer.swift` | Must match; the scheme handler strips it |
| `rawedit://app` | `apple/Shared/WebAppServer.swift` (`appScheme`, `appHost`) | Origin of IndexedDB / sessionStorage data |
| `raw-editor-recent`, `raw-editor-session` | IndexedDB / sessionStorage names | The IndexedDB one holds saved edits only in a browser (the Mac app moves it to `~/Documents/RawRush saves` once); renaming the sessionStorage one loses an in-progress edit on reload |
| `rawEditorBrowse`, `__rawEditorOpenURL`, `__rawEditorZoom` | JS ↔ Swift bridge | See [macos-app-and-release.md](macos-app-and-release.md) |
| `raw-editor-session`, `rawrush-hdr`, `rawrush-renderer` | sessionStorage / localStorage | The edit in progress; the HDR setting; a test switch that forces WebGL |
| `package.json` name `raw-editor`, version `1.0.1` | package.json | Unused; the app version is `MAC_VERSION` |
| "Masks" in code, "Local Looks" in UI | `src/masks/`, `MaskPanel` | Same feature |
