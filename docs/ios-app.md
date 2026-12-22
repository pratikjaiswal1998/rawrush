# The iPhone and iPad app (`ios/`)

RawRush for iPhone is the same editor as the Mac app: the built web app
(`dist/`) in a `WKWebView`, served over the `rawedit://` scheme, with photos
decoded natively by Core Image. Only the thin native shell differs.

## Layout

| Path | Role |
| --- | --- |
| `apple/Shared/WebAppServer.swift` | Mac + iPhone: the URL scheme handler (`BundleSchemeHandler`: serves `dist/`, `/__external/<token>` photo files, `/__decode`, `/__encode`, `/__encode-hdr`, `/__encode-video`, `/__share`) and `ScriptMessageRelay` |
| `apple/Shared/PhotoCodec.swift` | Mac + iPhone: `PhotoCodec` (decode any format with HDR, write JPEG, PNG and HDR JPEG), `PhotoDetails`, `PhotoFormats`, `ShareFiles` |
| `macos/main.swift` | The Mac shell (window, menus, panels, folder browsing, saved edits), compiled with `apple/Shared/*.swift` by `build-app.sh` |
| `ios/RawRush.xcodeproj` | The iPhone/iPad Xcode project |
| `ios/RawRush/` | The iPhone shell: `AppDelegate.swift` (scene, "Open in RawRush", `PhotoImports`), `EditorViewController.swift` (web view, share sheet, exports, dialogs), `PhotoPicker.swift` (Photos or Files), `Info.plist` (document types), `Assets.xcassets` |

The project uses Xcode's folder-synchronized groups: every file in
`ios/RawRush/` and `apple/Shared/` is part of the app with no project edits, so
new Swift files, assets or a new shared module just go in those folders. Code
both apps need belongs in `apple/Shared/` (use `#available(macOS …, iOS …, *)`
for OS checks; nothing AppKit or UIKit there).

## Building

Open `ios/RawRush.xcodeproj` in Xcode and run the RawRush scheme on a
simulator or your iPhone. The first build phase, "Build web editor", runs
`npm ci` (first time only) and `npm run build` in the repo root and copies
`dist/` into the app as `web/`, so the app always carries the current editor.
It needs Node from Homebrew (`/opt/homebrew/bin`). From the command line:

```bash
xcodebuild -project ios/RawRush.xcodeproj -scheme RawRush -destination 'platform=iOS Simulator,name=iPhone 18 Pro' build
```

To run on a real iPhone, pick your team under Signing & Capabilities (the
project ships with no team). Bundle id `io.github.pratikjaiswal1998.rawrush`,
iOS 18 or later, iPhone and iPad.

## How it differs from the Mac app

- **Opening photos.** The page's Open button calls
  `webkit.messageHandlers.rawRushPick` (`src/utils/native-pick.ts`, enabled by
  `__rawRushApp.pick`) instead of a file input: a web file input on iOS hands
  over a JPEG copy, which would lose ProRAW and HDR. The app asks "Photos" or
  "Files". Photos uses `PHPickerViewController` with
  `preferredAssetRepresentationMode = .current` and takes the RAW
  representation when there is one, so ProRAW (and RAW+JPEG) opens as RAW and
  HEIC keeps its gain map. No photo library permission is needed. "Open in
  RawRush" from Files, AirDrop or another app's share sheet works too.
- **Picked files** are copied to `Application Support/Photos/<uuid>/`
  (`PhotoImports`) so the HDR switch can decode them again and Recent can
  reopen them; the newest 40 are kept, older ones removed at launch.
- **Share and export.** The Share button and every export open the iOS share
  sheet (Save Image to Photos, Save to Files, AirDrop, Messages…).
- **Saved edits** are JSON files in the app's Documents › RawRush saves, as on
  the Mac (`ios/RawRush/EditSaves.swift`, same `rawRushSaves` messages). Each
  save records its photo copy relative to `PhotoImports.folder` (the app's
  container path changes on updates), so Recent opens it with its edits; if
  the copy is gone, Recent asks you to pick the photo again.
- **HDR** follows the screen's `potentialEDRHeadroom`: iPhones with an XDR
  display show HDR; the simulator reports SDR. WebGPU (HDR) needs iOS 26; on
  older iOS the WebGL renderer shows SDR.
- No folder browsing with arrow keys (no folders in Photos).
