# Architecture

## Layers

```
┌───────────────────────────── RawRush.app ─────────────────────────────┐
│ Swift wrapper (macos/main.swift)                                      │
│  NSWindow + WKWebView · menus · open/save panels · FolderBrowser      │
│  custom URL scheme  rawedit://app/raw-editor/…  serves dist/          │
│            ▲ evaluateJavaScript            │ postMessage(±1)          │
│            │ __rawEditorOpenURL, zoom      ▼ rawEditorBrowse          │
│ ┌─────────────────────── web app (src/) ──────────────────────────┐   │
│ │ React 19 UI ── Zustand store ── RenderPipeline (WebGL 2)         │   │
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
| `src/components/` | UI: `Editor` (layout, shortcuts, arrow-key hook, autosave), `Toolbar` (Open, file loading), `Canvas` (WebGL canvas, zoom/pan, mask worker wiring), panels (`AdjustmentPanel`, `ColorGradingPanel`, `MaskPanel`, `ExportDialog`), `MaskOverlay` (drag handles), `Histogram`, `Recent*` |
| `src/state/` | Zustand store (`editor-store.ts`) and types (`GlobalAdjustments`, history) |
| `src/raw/` | DNG/TIFF parsing, lossless JPEG decode, demosaic, color matrix, `raw-worker.ts` |
| `src/engine/` | `RenderPipeline`, shader compile helpers, texture helpers, GLSL in `shaders/` |
| `src/masks/` | Local Looks types, rasterizer (`shapes.ts`), `mask-worker.ts` |
| `src/utils/` | `file-io` (file input, encode, download), `video-export`, `recent-files` (saved edits: files via the Mac app, IndexedDB in a browser), `recent-edits` |
| `macos/` | `main.swift` wrapper, `Info.plist`, `make-icon.swift`, `build-app.sh` |

## State

`useEditorStore` (Zustand, `src/state/editor-store.ts`) holds:

- the decoded image: `originalImage` (`Float32Array`, linear RGBA, w×h×4),
  size, `fileName`;
- `adjustments` (`GlobalAdjustments`: exposure, contrast, highlights, shadows,
  whites, blacks, temperature, tint, vibrance, saturation, 8-channel HSL,
  shadow/mid/highlight color grading, sharpness);
- `masks` (Local Looks) and `activeMaskId`; `rotation` (0/90/180/270);
- UI state (tab, zoom/pan, histogram, before/after, loading);
- undo history: up to 50 snapshots of `{adjustments, masks}`. `pushHistory`
  is called before discrete changes (add/remove mask, reset); slider drags
  update state without pushing.

The `persist` middleware writes only the settings (not pixels) to
`sessionStorage` under `raw-editor-session`, so a reload keeps the edit but
asks for the file again. `merge` fills in newer fields from defaults so old
saves still load.

## Threads

- **Main thread:** React, WebGL rendering, export encoding.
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
| `base: '/raw-editor/'` | `vite.config.ts`, `basePath` in `main.swift` | Must match; the scheme handler strips it |
| `rawedit://app` | `main.swift` (`appScheme`, `appHost`) | Origin of IndexedDB / sessionStorage data |
| `raw-editor-recent`, `raw-editor-session` | IndexedDB / sessionStorage names | The IndexedDB one holds saved edits only in a browser (the Mac app moves it to `~/Documents/RawRush saves` once); renaming the sessionStorage one loses an in-progress edit on reload |
| `rawEditorBrowse`, `__rawEditorOpenURL`, `__rawEditorZoom` | JS ↔ Swift bridge | See [macos-app-and-release.md](macos-app-and-release.md) |
| `package.json` name `raw-editor`, version `1.0.1` | package.json | Unused; the app version is `MAC_VERSION` |
| "Masks" in code, "Local Looks" in UI | `src/masks/`, `MaskPanel` | Same feature |
