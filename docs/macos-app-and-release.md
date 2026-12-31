# macOS app wrapper, build and release

## The wrapper (`macos/main.swift` + `apple/Shared/`)

A single-file AppKit app (no Xcode project). Targets Apple Silicon, macOS 14+.

- **Window.** `NSWindow` with a transparent title bar over a dark background
  that matches the web toolbar, forced dark appearance, minimum 800×560.
  First launch is 85% of the usable screen, centred; later launches restore
  the autosaved frame (`RAWEditorWindow`), clamped on screen.
- **Hosting.** `WKWebView` loads `rawedit://app/raw-editor/index.html`.
  `BundleSchemeHandler` is a `WKURLSchemeHandler` that serves files from
  `Contents/Resources/web` (path-traversal checked, `no-cache`, JS served as
  `text/javascript`, 404 otherwise). A custom scheme gives module workers,
  IndexedDB and sessionStorage a stable origin that `file://` wouldn't. The
  same handler serves `/__external/<token>` for photos
  ([details](browsing-and-saved-edits.md)), and POST endpoints backed by
  `PhotoCodec` and `VideoEncoder` (Core Image, on their own queue):
  - `/__decode?name=&hdr=0|1[&src=<token>]`: decodes a photo (its bytes, or
    the served file `src` from disk) to linear extended-sRGB RGBA half
    floats, with `X-Width`, `X-Height`, `X-Orientation`, `X-HDR-Available`,
    `X-HDR`, `X-Peak` and `X-Details` headers. 404 if `src` is no longer known, 422 if
    macOS can't decode it. See [image-pipeline.md](image-pipeline.md).
  - `/__encode?w=&h=&space=&format=jpeg|png&quality=&details=`: RGBA bytes in,
    a JPEG or PNG with the photo's details out. See [export.md](export.md).
  - `/__encode-hdr?w=&h=&quality=&details=`: the HDR render
    in, a JPEG with a gain map out (macOS 15+).
  - `/__encode-video?…`: the photo in, a video out.
  - `/__share?name=&x=&y=&w=&h=`: a JPEG in; saved to a temporary file
    (`ShareFiles`) and shown in the macOS share menu at that rect, the page's
    Share button. See [export.md](export.md).

  Request bodies must be `ArrayBuffer`s: a `Blob` body reaches the handler
  empty.
- **Native services for the page:**
  - `runOpenPanelWith`: `NSOpenPanel` for the Open button. The picked file
    also becomes the folder-browsing anchor.
  - `WKDownloadDelegate`: exports arrive as downloads; an `NSSavePanel` asks
    where (default Pictures), offering the first free `_vN` name.
  - `runJavaScriptAlert/ConfirmPanel`: JS `alert`/`confirm` become `NSAlert`
    sheets (the editor uses `alert` for errors). An arrow key closes an alert
    sheet and browses on, as the arrow keys do in the page.
  - External `http(s)`/`mailto` links open in the default browser.
  - `webViewWebContentProcessDidTerminate`: reloads the page if the web process
    dies (large images can exhaust it).
- **Menus** (built in code): About/Hide/Quit; File ▸ Open… (⌘O), Close (⌘W);
  Edit (cut/copy/paste/select all); View ▸ Zoom In (⌘+ and ⌘=), Zoom Out
  (⌘−), Fit (⌘0), Reload (⇧⌘R).
- **Open from Finder.** `application(_:open:)` handles "Open With" and Dock
  drops. `Info.plist` declares document types (raw, JPEG, PNG, TIFF, HEIC/HEIF,
  WebP, AVIF, BMP, GIF) with `LSHandlerRank = Alternate`, so RawRush appears in
  Open With without taking over defaults. Opens that arrive before the window
  exists are queued.
- **Quit** when the last window closes.

### JS ↔ Swift bridge

| Direction | Name | Purpose |
| --- | --- | --- |
| web → Swift | `webkit.messageHandlers.rawEditorBrowse.postMessage({step: ±1, likedOnly})` | Arrow keys step through the folder. Registered through `ScriptMessageRelay`, which avoids a retain cycle |
| Swift → web | `window.__rawEditorOpenURL(src, name, browse, viewer)` | Open a served file; `viewer` (from Finder or the Dock) switches to the photo viewer. Swift polls up to 5 s for it to exist |
| Swift → web | `window.__rawEditorZoom('in'\|'out'\|'fit')` | View menu zoom |
| Swift → web | `window.__rawRushScroll = 'fingers'\|'wheel'\|'smooth'` | What the next wheel events come from, set when it changes (`EditorWebView`): fingers move a zoomed photo, a mouse zooms it. The events themselves look the same |
| Swift → web | `window.__rawRushApp = {decode, hdrExport, share, startInViewer}` | Set before the page loads: the app decodes photos; it can write HDR JPEGs (macOS 15+); it has the share menu; it was launched to open photos from Finder, so start in the photo viewer |
| Swift → web | `window.__rawRushScreenInfo = {headroom}` and a `rawrush-screen` event | The window's screen's potential EDR headroom (1 = SDR), at load and when the window changes screens or display settings change |
| Types | `src/vite-env.d.ts` | Declares them all |

Trackpad pinch arrives in WKWebView as WebKit gesture events; `Canvas.tsx`
turns them into zoom on the spot under the pointer. WebKit drops the ones that
come in while the page is busy. So while zooming, the canvas is only scaled, and
it's drawn at its new size once the zooming stops.

### Test hooks (command-line flags)

For scripted checks of the built app, not user features:
`--open <file>` (as from Finder, so in the photo viewer), `--press right@4,left@6.5` (arrow keys at times),
`--pick <file|CANCEL> [--pick-delay s]` (answers the file picker without a
panel), `--snapshot <out.png> [--snapshot-delay s]` (window image plus a JSON
status file, then quit), `--eval <js> [--eval-delay s]` (runs JS in the page;
set `window.__evalResult` to see it in the JSON), `--saves-dir <folder>` (saved
edits go there instead of `~/Documents/RawRush saves`) and `--float` (keeps the
window above other apps without taking focus, so a screenshot run renders).
With `--snapshot`, the page gets `window.__rawRushDebug` (the editor and HDR
stores, the renderer, and constructors for extra WebGL or WebGPU renderers to
compare them), keeps running while the window is hidden (a locked screen), and
the app quits 10 s after the status file even if the window can't draw a
snapshot. The JSON's second line includes each screen's EDR headroom
(`edr`). Test runs don't show the share menu (it could take the user's
clicks); the JSON's `share` says what it would have shown: the file, its size
and the anchor rect.

## Building (`macos/build-app.sh`)

Requires Node/npm and Xcode command-line tools (`swiftc`, `sips`, `iconutil`,
`codesign`).

```bash
npm ci
./macos/build-app.sh            # build into macos/build/
./macos/build-app.sh --install  # also copy to /Applications
./macos/build-app.sh --dmg      # also package macos/build/RawRush-<version>.dmg
```

Steps the script runs:

1. `npm run build` (`tsc -b && vite build`) → `dist/`.
2. Create `macos/build/RawRush.app`; copy `dist/` to `Contents/Resources/web`;
   delete `sw.js`, `registerSW.js`, `workbox-*.js`.
3. Fill `__VERSION__` and `__BUILD__` into `Info.plist` with `sed`.
4. `swiftc -O -target arm64-apple-macos14.0` with AppKit, WebKit and
   UniformTypeIdentifiers → `Contents/MacOS/RawRush`. **arm64 only.**
5. Icon: `make-icon.swift` draws a 1024 px PNG; `sips` makes the iconset sizes;
   `iconutil` produces `AppIcon.icns`.
6. **Ad-hoc signing** (`codesign --sign -`). Not notarized.
7. `--dmg`: stage the app plus a symlink to `/Applications`, then
   `diskutil image create` (UDZO), falling back to `hdiutil create` on older
   macOS. Output `macos/build/RawRush-<MAC_VERSION>.dmg`.
8. `--install`: replace `/Applications/RawRush.app`, re-register with
   LaunchServices, `touch` it, and restart the Dock so the icon refreshes.

`macos/build/` and `dist/` are git-ignored.

## Versioning and release

- The version is `MAC_VERSION` (semver) and `MAC_BUILD` (increase every build)
  at the top of `build-app.sh`. `package.json`'s version is unused.
- Changes go in `CHANGELOG.md` (Keep a Changelog format, under `[Unreleased]`
  until released). Tags are `vX.Y.Z`.
- Release flow:
  1. Bump `MAC_VERSION`/`MAC_BUILD`, move `[Unreleased]` entries under the new
     version with a date, update the compare links at the bottom.
  2. `./macos/build-app.sh --dmg`.
  3. Create a **draft** GitHub release for the tag and attach the DMG, e.g.
     `gh release create vX.Y.Z macos/build/RawRush-X.Y.Z.dmg --draft --title "RawRush X.Y.Z" --notes-file <notes>`
     and publish it after checking the draft.
- **First launch:** the app is ad-hoc signed and not notarized, so macOS blocks
  it. Users open **System Settings ▸ Privacy & Security ▸ Open Anyway**
  (documented in the README). Notarization would need a Developer ID
  certificate and is not set up.

## Known constraints

- Apple Silicon only (no x86_64 or universal build).
- The wrapper is not sandboxed. Folder browsing needs the user to grant Files &
  Folders access when macOS prompts.
- The web UI still contains the PWA-era responsive layout (a bottom sheet with
  tabs under a CSS breakpoint, a sidebar above it); the Mac window's 800 px
  minimum width is where that breakpoint matters. Check `App.css` for the exact value.
