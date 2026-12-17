# RawRush technical documentation

RawRush is a Mac photo viewer and editor (formerly "RAW Editor"). A React +
WebGL 2 editor runs inside a small native Swift app (a `WKWebView`). These
pages describe how it works. They were written against `main` at commit
`2cd070d` ("Name the app RawRush; masks become Local Looks").

| Page | What it covers |
| --- | --- |
| [architecture.md](architecture.md) | Layers, repo layout, state, threads, naming leftovers |
| [image-pipeline.md](image-pipeline.md) | Decoding (DNG, ProRAW fallback, other formats) and the GPU render pipeline |
| [local-looks.md](local-looks.md) | Masks: shapes, rasterization, compositing |
| [browsing-and-saved-edits.md](browsing-and-saved-edits.md) | Opening files, arrow-key folder browsing, per-photo saved edits |
| [export.md](export.md) | Image and video export |
| [macos-app-and-release.md](macos-app-and-release.md) | The Swift wrapper, `build-app.sh`, DMG, draft releases |

## Things in flux

Another change is being made to the app while this was written. Treat these
points as likely to go stale, and check the code:

- **Per-photo saved edits are moving.** Today they live in the web view's
  IndexedDB (database `raw-editor-recent`). The planned move is to files under
  `~/Documents/RawRush`. Not on `main` yet; see
  [browsing-and-saved-edits.md](browsing-and-saved-edits.md).
- **ProRAW JPEG XL.** `main` does not decode JPEG XL tiles. It shows the
  embedded JPEG preview instead (see [image-pipeline.md](image-pipeline.md)).
  A real decoder may be added.
- **Version.** Docs describe 1.0.0 (`MAC_VERSION` in `macos/build-app.sh`).
