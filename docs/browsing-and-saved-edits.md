# Opening files, folder browsing and saved edits

## Ways a photo gets opened

All of them end up in `loadFile` (`Toolbar.tsx`):

| Trigger | Route |
| --- | --- |
| Open button | `showOpenFilePicker` if present, else a hidden `<input type=file>` (`triggerFileInput`). In the Mac app, WKWebView answers with an `NSOpenPanel` (`runOpenPanelWith`) |
| Finder (double-click, "Open With"), Dock drop, launch args | Swift `open(url, viewer: true)` → `__rawEditorOpenURL(…, viewer=true)`: the page switches to the photo viewer first |
| File ▸ Open… (⌘O) | Swift `open(url)` → `__rawEditorOpenURL`, mode unchanged |
| Arrow keys | Web posts `{step: ±1, likedOnly}` → Swift `browse` → `__rawEditorOpenURL(…, browse=true)` |
| Recent list | Mac app, save with a `path`: `openSavedPhoto` → Swift `open {path}` → `open(url)`, as from Finder; if the photo isn't there, an `NSOpenPanel` asks where it is now. Otherwise `RecentTab` / `RecentDropdown` ask for the file again, re-decode it, call `restoreImage` with the saved entry, then `markEditBaseline()` |

Loads go through `enqueueLoad`: one at a time, and only the **newest** waiting
request runs, so mashing the arrow key can't mix up pixels from two photos.
The spinner shows only for explicit opens, not browsing.

## How Swift hands a file to the page

WKWebView can't read arbitrary paths, so `BundleSchemeHandler` serves files
over the custom scheme. `registerExternal(url)` stores the path under a random
token and returns `/__external/<token>`; Swift then runs JS:

```js
await window.__rawEditorOpenURL('/__external/<token>', 'photo.dng', browse, viewer)
```

`Toolbar` fetches that URL into a `File`, notes the token for it
(`rememberAppFile`), and calls `loadFile`. The app's decoder then reads the
photo from disk by its token (`/__decode?src=<token>`) instead of the page
sending its bytes back, which also lets very large files open, and the HDR
switch decodes it again the same way. Tokens stay valid after the fetch; only
the newest 32 are kept, since browsing registers one per arrow press. If the
page isn't loaded yet, opens are queued in `pendingLoads` and replayed in
`didFinish`.

## Folder browsing (arrow keys)

- **Web side** (`Editor.tsx`): active only if
  `window.webkit.messageHandlers.rawEditorBrowse` exists (i.e. inside the Mac
  app). Left/Right/Up/Down send −1/+1, except: modifier keys held, typing in
  text fields, selects or contenteditable, and Up/Down on a focused slider
  (which nudges the slider; Left/Right always browse).
- **Swift side** (`FolderBrowser`): a serial queue holding the current file.
  `resolve` lists the folder (skipping hidden files and non-regular files),
  keeps the extensions in `FolderBrowser.extensions` (same list as the web
  Open button), and picks the nearest name after/before the current one using
  `localizedStandardCompare`, which is Finder's name order. Matching by
  "nearest name" means it still works if the current file was renamed or
  deleted. Past either end nothing happens.
- If the folder can't be read (macOS Files & Folders permission), an alert
  explains how to allow it, once per folder.
- If a photo won't open, the page's error message (a JS `alert`, shown as a
  sheet) blocks the page. While it's up, an arrow key closes it and browses on
  in that direction (`alertArrowKey` in `main.swift`, a local key monitor), so
  one bad file doesn't stop a run through the folder.
- The current file is set by Open panel pick, `open(url)`, or each browse step.

## Per-photo saved edits

Every photo keeps its edits, however it's opened again: arrow keys, Finder,
⌘O, the Open button or Recent.

### Where they're stored

- **Mac app:** one JSON file per photo in `~/Documents/RawRush saves/`, named
  `<file name> [<size in bytes>].json`, e.g. `IMG_7623.DNG [16197799].json`.
  The name plus the byte size identifies a photo, so same-named photos in
  different folders don't share edits, and edits survive moving the photo.
  Two different photos with the same name and the exact same size would
  share edits (accepted). No cap: every photo you edit or explicitly open
  keeps a file.
- **Browser (dev server):** IndexedDB database `raw-editor-recent`, object
  store `files`, keyPath `fileName`, capped at 10 (`MAX_RECENT`), as before.

`src/utils/recent-files.ts` picks the backend: if
`window.webkit.messageHandlers.rawRushSaves` exists it uses files, otherwise
IndexedDB. A `RecentFile` is
`{fileName, fileSize?, openedAt, handle, adjustments, masks, rotation, path?}`; the
pixels are never stored, and `handle` is dropped from the JSON (WKWebView has
no `FileSystemFileHandle`, so it is always `null` in the Mac app).

### The native side (`EditSaves` in `macos/main.swift`)

A `WKScriptMessageHandlerWithReply` registered as `rawRushSaves`, so
`postMessage({op, …})` returns a promise. File work runs on a serial queue.

| `op` | Does |
| --- | --- |
| `get {file}` | The file's JSON text, or `null` |
| `put {file, json, ifAbsent?, modified?}` | Atomic write; creates the folder. `ifAbsent` skips an existing file; `modified` (ms) sets the file's modification date |
| `delete {file}` | Removes the file (used when converting old saves) |
| `trash {file}` | Moves it to the Trash (removing a photo from Recent) |
| `open {path}` | Recent: opens the photo at `path` as from Finder, or asks where it went; replies whether it was there |
| `recent {limit}` | JSON of the `limit` most recently modified files (newest first) |

`file` is the name without `.json`; Swift replaces `/` and `:`, strips
leading dots and caps the name at 240 bytes. If a write fails (for example
Documents access was denied), an alert explains Files & Folders access, once
per launch. Info.plist carries `NSDocumentsFolderUsageDescription`; because
the app is ad-hoc signed, macOS may ask for Documents access again after a
rebuild.

### Photo viewer and editor

`src/state/mode-store.ts` holds the mode: `viewer` (the photo fills the window)
or `editor`. In the viewer, `Editor` adds `editor--viewer`, which hides the
sidebar, the bottom sheet and the histogram (still mounted, so the editor
comes back as it was); `MaskOverlay` draws no handles; the toolbar drops
Undo, Redo, Rotate and Histogram; and the editing keys (Z, X, R, 1–6) do
nothing. The arrow keys browse in both modes.

Photos opened from Finder or the Dock switch to the viewer (`viewer` above).
When the app is launched to open photos, `__rawRushApp.startInViewer` starts
the page in the viewer, so the editor doesn't flash up first. Everything else
(Open, ⌘O, Recent, the arrow keys, drag and drop) keeps the current mode. The
toolbar's View/Edit switch sits between HDR and Share; those three come last
in both modes, so they stay in place when you switch.

### Saving, restoring and Recent

- **Autosave:** `Editor` debounces 2 s after any change to adjustments,
  masks, rotation or file, and calls `persistCurrentEdits`. `loadFile` also
  calls it before replacing a photo, so the last edit isn't lost when you flip
  away within 2 s, and `Editor` calls it when the page is hidden (iOS may end
  it then) and once when the page loads, for edits only the session still has.
- **Creating entries** (`src/utils/recent-edits.ts`): `markEditBaseline()`
  records the photo's name, size and settings right after it loads.
  `persistCurrentEdits` updates the photo's existing entry; otherwise it
  creates one **only if the settings differ from that baseline**. So browsing
  past photos creates nothing. An explicit open (not browsing) does create an
  entry, so the photo shows in Recent.
- **Restoring:** `loadFile` looks up `getRecentFile(name, size)` for every
  open, browsing or not. If an entry exists, `restoreImage` loads the pixels
  plus the saved adjustments, masks and rotation (merged over defaults, so
  older saves gain newer fields), and the entry's `openedAt` is bumped.
  Otherwise the photo starts fresh (`setImage`, auto-rotate from orientation).
- **Recent** lists the 10 most recently modified save files, sorted by
  `openedAt`. In the Mac app, `put` adds the photo's `path` to its save when
  the app handed that photo (same name and size) to the page
  (`EditSaves.notePhoto`, from `load` and the file panel), so clicking it in
  Recent reopens it from there. Removing one moves its save file to the Trash
  (on the iPhone it's deleted). The row stays, with Undo, until the list
  closes; Undo writes the save again. If the removed photo is the open one,
  only another change saves it again.
- Separately, `sessionStorage` (`raw-editor-session`) keeps the current edit
  across a page reload.

### Liked photos

`src/state/likes-store.ts` holds the liked photos (heart button or L, in
`Likes.tsx`; the apps only). Each is a small JSON file, `{fileName, fileSize,
likedAt, path}`, named like the photo's save, in Documents › RawRush likes
(`LikedPhotos` in `apple/Shared`, ops `likeList`, `likePut`, `likeRemove`,
`likeFile` of `rawRushSaves`; with `--saves-dir`, its Likes folder). The app adds
`path`, and corrects it when a liked photo that had moved is opened again.

"Arrow keys show only liked photos" (Recent › Liked, Mac) sends `likedOnly` with
each step; `FolderBrowser` then skips files without a like. It isn't kept after a
relaunch. Sharing them all: [export.md](export.md).

### Sorting Recent and Liked

`src/state/sort-store.ts` keeps each list's order (time or name, either way) in
localStorage (`rawrush-list-sort`). Time is `openedAt` in Recent and `likedAt` in
Liked. Recent still holds the 10 latest photos; the order only arranges those.
Names compare without the file type.

Sorted by name, a list also sets the arrow keys' order on the Mac: opening a photo
from it (or choosing the order while its photo is open) sends the list's paths, and
`FolderBrowser` goes through those, across folders, skipping files that are gone.
"Liked only" does the same with the liked photos. Sorted by time, or with the photo
opened any other way, the arrow keys stay in its folder.

### Deleting a photo

The trash button and D (Mac only, `src/utils/delete-photo.ts`) send
`photoDeleteAsk`; the app shows a sheet and answers `remove`, `trash` or
`cancel` (test hook: `--delete-answer`). The page then finishes any save under
way and lets go of the photo's name, so autosave can't write its edits again,
and sends `photoDelete`:

- **Remove from RawRush** keeps the file and lists it (path and size) in
  Application Support › RawRush › removed.json (`RemovedPhotos`; with
  `--saves-dir`, its Removed folder). The arrow keys skip listed photos.
  Opening one from Finder, Open or Recent takes it off the list.
- **Move to Trash** moves the file to the Trash.

Both move its save file to the Trash and take its like back. `showNext` then
loads the folder's next photo, or the previous one after the last; with none
left, `__rawEditorClosePhoto` empties the page.

### Renaming a photo (Mac)

A click on the name in the toolbar, Rename… in the right-click menu or the pencil
in Recent opens `RenameDialog`. `renamePhoto` (`recent-edits.ts`) saves the open
photo's edits, then `op: 'rename' {file, path, to}` renames the file where it is
(`EditSaves.rename`): the extension stays, no other file is ever replaced
(`RENAME_EXCL`), and the photo must still be the size its save says. Its save and
like move to the new name, and the arrow keys and the page's file tokens follow.
Saves and renames take turns, so none lands under the old name. A copy of the
photo in another folder that shared its edits (same name and size) no longer does.

Not on the iPhone: its photos are copies, and picking one again from Photos under
its old name wouldn't find its edits.

### Duplicating a photo (Mac)

Duplicate in the right-click menu (`duplicatePhoto`) saves the open photo's edits,
then `op: 'duplicate' {file, path}` copies the file next to it as "x copy.jpg"
(then "x copy 2.jpg"), never over another file, and its save under the copy's name.
The like isn't copied. The copy opens, right after its original in the arrow keys'
order.

### Moving edits saved by older builds

Builds before this change kept edits in IndexedDB by name only. On the first
save-file call, `moveIndexedDbSaves` copies each IndexedDB entry to
`<file name>.json` (`ifAbsent`, modification date = its `openedAt`) and then
deletes the IndexedDB database. If anything fails it tries again on the next
call. The first time such a photo is opened again, `getSaved` finds the
name-only file, writes `<name> [<size>].json` and deletes the old one.

### Testing

`--saves-dir <folder>` makes a test run read and write saves there instead of
`~/Documents/RawRush saves`; use it with a test copy (different bundle ID) so
your own saves aren't touched.
