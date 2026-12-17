# RawRush changelog

Notable changes to RawRush. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Releases are tagged `vX.Y.Z`.

## [Unreleased]

## [1.0.0] - 2026-12-17

First release of RawRush, the Mac app built on the RAW Editor web app, for
Apple Silicon Macs on macOS 14 or later. Masks are called Local Looks here.

### Added

- Every photo's edits are saved as a small file in Documents › RawRush saves
  and come back however the photo is opened: arrow keys, Finder or the Open
  button. Photos with the same name are told apart by their file size. Edits
  saved by earlier builds move there on first launch.
- A native window around the editor: the standard Open and Save panels,
  exports saved as downloads, and "Open With" from Finder for DNG, JPEG,
  HEIC, PNG, TIFF and other image types.
- Arrow keys step to the previous or next photo in the current photo's
  folder, in Finder's name order. Each photo keeps its own edits, and photos
  you only flip past aren't added to Recent.
- Trackpad pinch to zoom, plus View menu zoom: ⌘+, ⌘− and ⌘0 to fit.
- App icon.

### Changed

- RAW files open faster: quicker demosaicing and lossless JPEG decoding, and
  the embedded preview of a ProRAW file is found through its image
  directories instead of a byte scan.
- Less work while editing: masks are only redrawn when their shape changes,
  and the canvas no longer re-renders for UI-only changes.

### Fixed

- Choosing a photo with Open could do nothing at all.

[Unreleased]: https://github.com/pratikjaiswal1998/rawrush/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/pratikjaiswal1998/rawrush/releases/tag/v1.0.0
