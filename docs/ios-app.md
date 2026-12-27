# The iPhone and iPad app (`ios/`)

RawRush for iPhone is the same editor as the Mac app: the built web app
(`dist/`) in a `WKWebView`, served over the `rawedit://` scheme, with photos
decoded natively by Core Image. Only the thin native shell differs.

## Layout

| Path | Role |
| --- | --- |
| `apple/Shared/WebAppServer.swift` | Mac + iPhone: the URL scheme handler (`BundleSchemeHandler`: serves `dist/`, `/__external/<token>` photo files, `/__decode`, `/__encode`, `/__encode-hdr`, `/__encode-video`, `/__share`) and `ScriptMessageRelay` |
| `apple/Shared/PhotoCodec.swift` | Mac + iPhone: `PhotoCodec` (decode any format with HDR, write JPEG, PNG and HDR JPEG), `PhotoDetails`, `PhotoFormats`, `ShareFiles` |
| `apple/Shared/SavedFiles.swift` | Mac + iPhone: the JSON files for each photo's edits and for presets (names, listing, writing) |
| `macos/main.swift` | The Mac shell (window, menus, panels, folder browsing, saved edits), compiled with `apple/Shared/*.swift` by `build-app.sh` |
| `ios/RawRush.xcodeproj` | The iPhone/iPad Xcode project |
| `ios/RawRush/` | The iPhone shell: `AppDelegate.swift` (scene, "Open in RawRush", `PhotoImports`), `EditorViewController.swift` (web view, share sheet, exports, dialogs), `EditSaves.swift` (saved edits and presets), `PhotoPicker.swift` (Photos or Files), `Info.plist` (document types), `Assets.xcassets` |

The project uses Xcode's folder-synchronized groups: every file in
`ios/RawRush/` and `apple/Shared/` is part of the app with no project edits, so
new Swift files, assets or a new shared module just go in those folders. Code
both apps need belongs in `apple/Shared/` (use `#available(macOS …, iOS …, *)`
for OS checks; nothing AppKit or UIKit there).

## Building

Open `ios/RawRush.xcodeproj` in Xcode and run the RawRush scheme on a
simulator or your iPhone. The first build phase, "Build web editor", runs
`npm ci` (first time only) and `npm run build` in the repo root and copies
`dist/` into the app as `web/`, so the app always carries the current editor;
if the editor doesn't build, neither does the app. It needs Node from Homebrew
(`/opt/homebrew/bin`). From the command line:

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
  HEIC keeps its gain map. No photo library permission is needed. A photo
  that's only in iCloud shows its progress, with Cancel (`PhotoLoadingNote`).
  "Open in RawRush" from Files, AirDrop or another app's share sheet works too.
- **Copies.** Every photo is copied to `Application Support/Photos/<uuid>/`
  (`PhotoImports`) so the HDR switch can decode it again and Recent can reopen
  it. At launch only the copies of the 20 photos opened or edited last are
  kept, plus those of liked photos, and those that other apps handed over (`received-<uuid>/`) for as
  long as their edits are saved: the iPhone may have no other copy of those.
  iOS's own copy of a handed-over photo, in Documents › Inbox, is removed once
  it's copied.
- **When iOS closes the page or the app** to free memory, the photo comes back
  with its last edits. `EditorViewController.photo` is opened again whenever
  the page is loaded again, and the scene's `stateRestorationActivity` brings
  it back after a launch. Not if the page is closed twice within a minute, or
  if the app ended while it was on screen: then the photo may be the reason.
- **Share and export.** The Share button and every export open the iOS share
  sheet (Save Image to Photos, Save to Files, AirDrop, Messages…). The files
  are temporary and removed at the next launch.
- **Saved edits** are JSON files in the app's Documents › RawRush saves, as on
  the Mac (`ios/RawRush/EditSaves.swift`, same `rawRushSaves` messages). Each
  save records its photo copy relative to `PhotoImports.folder` (the app's
  container path changes on updates), so Recent opens it with its edits; if
  the copy is gone, Recent asks you to pick the photo again. Presets are in
  Documents › RawRush presets, the same files as on the Mac.
- **Touch.** Drag and pinch move and zoom the photo, a double tap zooms in and
  back out, and holding it shows the original (`Canvas`). The ⋯ button opens
  what's a right-click on the Mac: copy and paste settings, presets and Reset
  Adjustments (`SettingsMenu`). In the bottom panel Color Grading is one wheel
  with a dot for each range, sized to fit without scrolling (`GradingWheel`);
  the sidebar on wider screens has the Mac's three wheels.
- **HDR** follows the screen's `potentialEDRHeadroom`: iPhones with an XDR
  display show HDR; the simulator reports SDR. WebGPU (HDR) needs iOS 26; on
  older iOS the WebGL renderer shows SDR.
- No folder browsing with arrow keys: albums are in the Photos picker. The heart
  is on the photo (the toolbar has no room), and liked photos are in Recent › Liked.
