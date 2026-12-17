# Opening files, folder browsing and saved edits

> **In flux.** This page describes `main` at `2cd070d`. Saved edits are being
> moved from IndexedDB to files under `~/Documents/RawRush`. The "current
> behaviour" sections will change; the browsing flow should not.

## Ways a photo gets opened

All of them end up in `loadFile` (`Toolbar.tsx`):

| Trigger | Route |
| --- | --- |
| Open button | `showOpenFilePicker` if present, else a hidden `<input type=file>` (`triggerFileInput`). In the Mac app, WKWebView answers with an `NSOpenPanel` (`runOpenPanelWith`) |
| File ▸ Open… (⌘O), Finder "Open With", Dock drop, launch args | Swift `open(url)` → `__rawEditorOpenURL` |
| Arrow keys | Web posts ±1 → Swift `browse` → `__rawEditorOpenURL(…, browse=true)` |
| Recent list | `RecentTab` / `RecentDropdown` re-decode the file and call `restoreImage` |

Loads go through `enqueueLoad`: one at a time, and only the **newest** waiting
request runs, so mashing the arrow key can't mix up pixels from two photos.
The spinner shows only for explicit opens, not browsing.

## How Swift hands a file to the page

WKWebView can't read arbitrary paths, so `BundleSchemeHandler` serves files
over the custom scheme. `registerExternal(url)` stores the path under a random
token and returns `/__external/<token>`; Swift then runs JS:

```js
await window.__rawEditorOpenURL('/__external/<token>', 'photo.dng', browse)
```

`Toolbar` fetches that URL into a `File` and calls `loadFile`. A token is
removed once it's fetched; only the newest 32 are kept, because superseded
arrow-key requests are never fetched. If the page isn't loaded yet, opens are
queued in `pendingLoads` and replayed in `didFinish`.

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
- The current file is set by Open panel pick, `open(url)`, or each browse step.

## Per-photo saved edits (current behaviour)

Edits are saved **by file name**, not by path or content hash.

- Store: IndexedDB database `raw-editor-recent`, object store `files`,
  keyPath `fileName` (`src/utils/recent-files.ts`). A `RecentFile` is
  `{fileName, openedAt, handle, adjustments, masks, rotation}`. The pixels are
  never stored. `handle` is a `FileSystemFileHandle` when the browser allows
  it (the Mac app's WKWebView doesn't, so it is `null` and Recent re-prompts
  for the file).
- Capped at 10 entries (`MAX_RECENT`); oldest `openedAt` is dropped first.
- **Autosave:** `Editor` debounces 2 s after any change to adjustments,
  masks, rotation or file, and calls `persistCurrentEdits`.
  `loadFile` also calls it before replacing a photo, so the last edit isn't
  lost when you flip away within 2 s.
- **Creating entries** (`src/utils/recent-edits.ts`): `persistCurrentEdits`
  updates an existing entry; otherwise it creates one **only if the settings
  differ from the baseline** captured by `markEditBaseline()` right after the
  photo loaded. So merely browsing past photos adds nothing to Recent and
  can't push edited photos out of the 10.
- **Restoring:** browsing (`browse=true`) looks up the file name; if an entry
  exists, `restoreImage` loads pixels plus the saved adjustments, masks and
  rotation (merged over defaults, so older saves gain newer fields). An
  explicit Open starts fresh (new `setImage`, auto-rotate from orientation)
  and overwrites that file's entry.
- Separately, `sessionStorage` (`raw-editor-session`) keeps the current edit
  across a page reload.

Known limits of this design, which the planned move is meant to address:
same-named files in different folders collide; entries live in WebKit's data
store for the app (not visible or portable); the 10-entry cap discards edits.

## Planned: `~/Documents/RawRush` saves

Not implemented on `main` when this was written. When it lands, update:
the storage description above, the key (path vs. name), the cap, migration
from `raw-editor-recent`, and the Privacy note in the README ("only edit
settings are saved locally").
