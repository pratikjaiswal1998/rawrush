# RawRush changelog

Notable changes to RawRush. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Releases are tagged `vX.Y.Z`.

## [Unreleased]

### Added

- Like photos: a heart on every photo (in the toolbar on Mac and iPad, on the
  photo on iPhone), or the L key. Recent has a Liked list with the liked photos
  from every folder.
- Share can send all liked photos at once, each with its own edits.
- Mac: the arrow keys can show only a folder's liked photos.
- Mac: delete the open photo with the trash button or the D key, in the viewer
  and the editor. RawRush asks whether to remove it from RawRush only (the file
  stays in Finder) or move it to the Trash, then shows the next photo.
- Sort the Recent and Liked lists by time or name, either way. Each list keeps
  its own order. Names compare without the file type (01.png, 02.jpg, 04.png).
- Mac: with a list sorted by name, the arrow keys go through that list in its
  order, also from one folder to another.
- Mac: Duplicate in the right-click menu copies the photo, with its edits, and
  opens the copy. Each has its own edits from then on.
- Mac: rename a photo's file: click its name in the toolbar, or the pencil in
  Recent. Its edits and like stay with it.

### Changed

- Mac: two fingers on the trackpad move a zoomed photo. They used to zoom it:
  pinch for that, or hold ⌘ or ⌥ with two fingers. A mouse wheel still zooms.

### Fixed

- Mac: a pinch or the mouse wheel zooms in on the spot under the pointer. It
  always zoomed in on the middle of the photo.
- Mac: a zoomed photo can be moved, with two fingers or by dragging it.
- Mac: pinching a big photo keeps up with your fingers, and every notch of a
  mouse wheel zooms the same, also when it's turned slowly.
- Mac: zoomed out, a photo is no longer smaller than its zoom, and the handles
  of a Local Look are on their spot on a photo that's smaller than the window.
- Rotating a zoomed photo keeps the same part of it in view.

## [2.1.0] - 2026-12-25

### Changed

- iPhone: Color Grading is one wheel with a dot each for shadows, midtones and
  highlights, also in Local Looks. Pull a dot toward a color, and farther out
  for more of it. Hue and Amount are beside the wheel, so there's nothing to
  scroll.

### Fixed

- Mac and iPad: the handles of a Local Look go away when you use another
  section, such as Export, as they do on the iPhone. The look stays; click it
  to get its handles back.
- Mac and iPad: clicking a look of a photo you open again shows its handles.
- iPhone: turning the phone sideways with the panel pulled up no longer fills
  the screen with it, with its handle out of reach. The panel keeps its share of
  the screen both ways.

## [2.0.0] - 2026-12-23

### Added

- iPhone and iPad: a ⋯ button for copying and pasting settings, presets and
  Reset Adjustments, which needed a right-click.
- iPhone and iPad: press and hold the photo to see the original, and double-tap
  it to zoom in and back out.
- iPhone and iPad: a photo that's only in iCloud shows how far it is, with
  Cancel.

### Changed

- iPhone: Undo, Redo, Rotate and the histogram are on the panel, above the
  tabs. In the top bar they pushed View, Edit and Share off the screen.
- A photo removed from Recent, or a deleted preset, has an Undo until the list
  closes. On the iPhone its edits were gone for good at once.
- Text is in Apple's own font. The apps no longer load a font from the
  internet, which could leave them blank for minutes on a bad connection.
- iPhone and iPad: RawRush keeps its copies of the last 20 photos instead of
  40, clears old exports when it opens, and no longer stores photos opened from
  other apps twice.
- Videos in the Mac and iPhone apps are H.265, and Dolby Vision HDR (10-bit,
  profile 8.4, as iPhones record) when the photo is showing HDR. They were
  H.264 in SDR, with HDR photos looking washed out.
- Video export shows the frame live: drag the photo to move it and pinch to
  resize it, with your fingers or on a trackpad, or use Fit, Fill and the Size
  slider. Choose the shape (now also the photo's own) and, in the apps, the
  format: Dolby Vision, H.265 or H.264.
- iPhone and iPad: the Export tab opens on "Save photo" (without the second
  preview), and the video options are folded under "Make a video", so a photo
  isn't exported as a video by mistake.
- The editor works in Display P3. A saved edit with strong color changes (HSL,
  Color Grading, Temperature) can look slightly different than before.
- WebP export is only offered where the browser can write it. The apps and
  Safari can't: they saved a PNG under a .webp name.

### Fixed

- iPhone and iPad: when iOS closes RawRush in the background, or the editor
  runs out of memory, the photo comes back with your last edit. It was closed,
  and an edit made less than 2 seconds before was lost.
- Undo and Redo go one step at a time and cover everything: sliders, rotating,
  and moving, resizing or inverting a look. Redo brings back the last change.
- A zoomed photo can't be moved off the screen any more.
- A photo removed from Recent while it's open stays removed.
- Sliders show their blue bar again, from the middle for settings that go both
  ways.
- Photos keep their Display P3 colors, on screen and in exports. iPhone photos
  are Display P3, but RawRush cut them down to the smaller sRGB range, so the
  strongest reds, oranges and greens came out duller than in Photos.
- Exported and shared photos keep the original's details in the Mac and iPhone
  apps: capture date, camera, lens, exposure, location, caption and credit.
- HSL luminance leaves grays alone: the Red slider also changed every pure
  gray, white and black.
- Videos have their blurred, darkened background again in the Mac and iPhone
  apps, where it came out as a sharp second copy of the photo.

## [1.1.0] - 2026-12-19

### Added

- RawRush for iPhone and iPad, as source code (`ios/RawRush.xcodeproj`): the
  same editor, with photos from Photos or Files opened as the originals
  (ProRAW stays RAW, HDR photos keep HDR), "Open in RawRush" from other apps,
  and the share sheet for Share and every export. Build it with Xcode; the
  release download is the Mac app only. The Mac and iPhone apps share their
  Swift photo decoder and web server (`apple/Shared/`).
- HDR. iPhone ProRAW, and iPhone HEIC and JPEG photos with a gain map, show
  their brighter-than-white highlights on an HDR display and keep them through
  every edit. HDR is on automatically when the window is on an HDR screen; the
  HDR button in the toolbar turns it on or off, keeping your edits.
- A badge on the photo says whether it's showing HDR or SDR, and "SDR display"
  when an HDR photo is on a screen that can't show HDR.
- JPEG export can save HDR: an "HDR (gain map)" option keeps the highlights in
  a gain map for Photos and other HDR-aware apps (macOS 15 or later).
- When a photo won't open while you browse, an arrow key closes the error
  message and moves on to the next photo in that direction.
- A photo viewer. A photo you open from Finder (double-click, Open With or the
  Dock) fills the window, like a photo viewer, with only the HDR switch, a
  View/Edit switch and Share at the top; Edit brings out the editing tools.
  The View/Edit switch, next to HDR, flips between the two at any time, and
  the arrow keys browse the folder in either. Editing keys do nothing in the
  viewer.
- Recent opens a photo straight from where it is on your Mac, with its edits.
  If the photo was moved, RawRush asks where it is now. (Before, it asked you
  to find the file every time.)
- A Share button in the toolbar opens the macOS share menu (AirDrop,
  Messages, Mail, Notes, Photos and more) with the photo and its edits, as a
  full-size JPEG that keeps HDR when the photo is HDR.
- Copy and paste settings. Right-click (or two-finger click) a photo and
  choose Copy Settings, then right-click another photo and choose Paste
  Settings to give it the same look, Local Looks included (its rotation
  stays). ⌘C and ⌘V do the same, Undo takes a paste back, and the copied
  settings stay copied while you browse and after you quit. Right-click a
  photo in Recent to copy its settings or paste into it without opening it.
- Presets. Save Settings as Preset… keeps a look under a name, and the
  Presets submenu applies it to any photo. Each preset is a small file in
  Documents › RawRush presets, so you can back them up or share them.
- More photo formats: every camera RAW macOS supports (Canon CR2/CR3, Nikon
  NEF, Sony ARW, Fujifilm RAF, Olympus ORF, Panasonic RW2, Pentax, Leica,
  Hasselblad, Phase One and more), JPEG XL, OpenEXR, Radiance HDR, Photoshop
  PSD, JPEG 2000 and Canon/Fujifilm HIF. Open, File › Open…, "Open With" in
  Finder and arrow-key browsing all take them.
- HDR for more photos: gain-map AVIF and JPEG XL, PQ and HLG photos (HDR AVIF,
  HEIC, JPEG XL, 16-bit PNG and TIFF), and floating-point photos with
  highlights above white (OpenEXR, Radiance, 16/32-bit float TIFF). With HDR
  off they are tone mapped to SDR the way macOS shows them on an SDR screen.

### Changed

- Photos are decoded by macOS. iPhone ProRAW opens from its real raw data
  instead of the embedded preview, and every photo is color-managed. Photos
  open at up to 12 MP (a 48 MP ProRAW at half size); a ProRAW opens in about
  half a second.
- The editor draws with WebGPU, which can show HDR. The WebGL renderer stays
  as the fallback and gives the same picture.
- Exports are named after the photo with a version instead of a timestamp:
  `IMG_1234_v1.jpg`, or `_v2` and so on if that name is already in the folder.
- With HDR on, the histogram reaches past SDR white: a marked HDR area with
  ticks at +1, +2… stops (up to +4) shows how far the highlights go. Before,
  it stopped at SDR white, so HDR on and off looked the same.

### Fixed

- Clicking Recent seemed to do nothing: its list was cut off by the edge of
  the toolbar.
- A photo turned 90° or 270° exported squashed into the unturned shape.
- Very large photos (such as a 290 MB TIFF) failed to open with "The I/O read
  operation failed".
- A PQ or HLG photo with HDR off showed its highlights clipped instead of tone
  mapped.
- A photo with the wrong file extension opens anyway: RawRush goes by what the
  file is.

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

[Unreleased]: https://github.com/pratikjaiswal1998/rawrush/compare/v2.1.0...HEAD
[2.1.0]: https://github.com/pratikjaiswal1998/rawrush/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/pratikjaiswal1998/rawrush/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/pratikjaiswal1998/rawrush/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/pratikjaiswal1998/rawrush/releases/tag/v1.0.0
