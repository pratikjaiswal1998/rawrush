# RawRush technical documentation

RawRush is a Mac photo viewer and editor (formerly "RAW Editor"). A React
editor (WebGPU, or WebGL 2 where WebGPU is missing) runs inside a small native
Swift app (a `WKWebView`) that also decodes photos with macOS. These pages
describe how it works. They were written against `main` at commit `2cd070d`
("Name the app RawRush; masks become Local Looks") and updated for HDR in
1.1.0.

| Page | What it covers |
| --- | --- |
| [architecture.md](architecture.md) | Layers, repo layout, state, threads, naming leftovers |
| [image-pipeline.md](image-pipeline.md) | Decoding (macOS in the app; the page's DNG and other decoders as fallback), the two GPU renderers, HDR |
| [local-looks.md](local-looks.md) | Masks: shapes, rasterization, compositing |
| [browsing-and-saved-edits.md](browsing-and-saved-edits.md) | Opening files, arrow-key folder browsing, per-photo saved edits |
| [export.md](export.md) | Image export (including HDR JPEG with a gain map) and video export |
| [macos-app-and-release.md](macos-app-and-release.md) | The Swift wrapper, `build-app.sh`, DMG, draft releases |
| [ios-app.md](ios-app.md) | The iPhone/iPad app: Xcode project, shared Swift code, how it differs |

## Things in flux

These points are likely to change; check the code:

- **HDR beyond JPEG.** Only JPEG exports can be HDR (gain map). HEIC or AVIF
  HDR export, and HDR in the video export, may be added.
- **Version.** Docs describe 1.1.0 (`MAC_VERSION` in `macos/build-app.sh`).
