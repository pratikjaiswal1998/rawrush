import type { GlobalAdjustments } from '../state/types'
import type { Mask } from '../masks/types'

export interface RecentFile {
  fileName: string                      // the photo's file name
  fileSize?: number                     // its size in bytes: with the name, tells same-named photos apart
  openedAt: number                      // ms timestamp
  handle: FileSystemFileHandle | null   // null if FSA not available or couldn't be stored
  adjustments: GlobalAdjustments
  masks: Mask[]
  rotation: number
  path?: string                         // Mac app: where the photo is (added by the app), so Recent can open it
}

type Settings = Pick<RecentFile, 'adjustments' | 'masks' | 'rotation'>

// Where each photo's edits are saved:
// - In the Mac app, every photo's edits are a small JSON file in
//   Documents › RawRush saves (EditSaves in macos/main.swift), named after the
//   photo and its size. Recent lists the 10 most recently opened or edited.
// - In a browser, they stay in IndexedDB, keyed by file name, and only the 10
//   most recent photos keep theirs.
const MAX_RECENT = 10
const DB_NAME = 'raw-editor-recent'
const STORE_NAME = 'files'

// ---- Mac app: files in Documents › RawRush saves

type SavesMessage =
  | { op: 'get' | 'delete' | 'trash'; file: string }
  | { op: 'put'; file: string; json: string; ifAbsent?: boolean; modified?: number }
  | { op: 'recent'; limit: number }
  | { op: 'open'; path: string; list?: string[] }
  | { op: 'rename'; file: string; path?: string; to: string }
  | { op: 'duplicate'; file: string; path?: string }

const nativeSaves = () => window.webkit?.messageHandlers?.rawRushSaves

/** The save file's name, without `.json`. */
const saveName = (fileName: string, fileSize?: number) =>
  fileSize === undefined ? fileName : `${fileName} [${fileSize}]`

const toJson = (entry: RecentFile) => JSON.stringify({ ...entry, handle: undefined }, null, 1)
const fromJson = (json: string): RecentFile => ({ ...JSON.parse(json), handle: null })

// Edits saved before this (in IndexedDB, by file name only) move into the
// folder once, as `<name>.json`; each is renamed to `<name> [<size>].json`
// the first time its photo is opened again.
let migration: Promise<void> | undefined
function moveIndexedDbSaves(): Promise<void> {
  migration ??= (async () => {
    if (!(await indexedDB.databases()).some((d) => d.name === DB_NAME)) return
    const db = await openDb()
    const entries = await idbGetAll(db)
    db.close()
    for (const entry of entries) {
      await nativeSaves()!.postMessage({
        op: 'put', file: entry.fileName, json: toJson(entry), ifAbsent: true, modified: entry.openedAt,
      })
    }
    indexedDB.deleteDatabase(DB_NAME)
  })().catch(() => {
    migration = undefined // try again next time, e.g. once Documents access is allowed
  })
  return migration
}

async function callSaves(message: SavesMessage): Promise<unknown> {
  await moveIndexedDbSaves()
  return nativeSaves()!.postMessage(message)
}

async function getSaved(fileName: string, fileSize?: number): Promise<RecentFile | undefined> {
  const json = await callSaves({ op: 'get', file: saveName(fileName, fileSize) })
  if (typeof json === 'string') return { ...fromJson(json), fileName, fileSize }
  if (fileSize === undefined) return undefined
  const legacy = await callSaves({ op: 'get', file: fileName })
  if (typeof legacy !== 'string') return undefined
  const entry = { ...fromJson(legacy), fileName, fileSize }
  await callSaves({ op: 'put', file: saveName(fileName, fileSize), json: toJson(entry) })
  await callSaves({ op: 'delete', file: fileName })
  return entry
}

// ---- Browser: IndexedDB

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE_NAME, { keyPath: 'fileName' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbPut(db: IDBDatabase, entry: RecentFile): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(entry)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

function idbGetAll(db: IDBDatabase): Promise<RecentFile[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).getAll()
    req.onsuccess = () => resolve(req.result as RecentFile[])
    req.onerror = () => reject(req.error)
  })
}

function idbDelete(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

// ---- API

export async function saveRecentFile(entry: RecentFile): Promise<void> {
  if (nativeSaves()) {
    await callSaves({ op: 'put', file: saveName(entry.fileName, entry.fileSize), json: toJson(entry) })
    return
  }
  const db = await openDb()
  try {
    await idbPut(db, entry)
  } catch {
    // Some browsers can't serialize FileSystemFileHandle — store without it
    await idbPut(db, { ...entry, handle: null })
  }
  // Trim to max entries
  const all = await idbGetAll(db)
  if (all.length > MAX_RECENT) {
    all.sort((a, b) => a.openedAt - b.openedAt)
    for (let i = 0; i < all.length - MAX_RECENT; i++) {
      await idbDelete(db, all[i].fileName)
    }
  }
}

export async function getRecentFiles(): Promise<RecentFile[]> {
  let all: RecentFile[]
  if (nativeSaves()) {
    const list = await callSaves({ op: 'recent', limit: MAX_RECENT })
    all = (Array.isArray(list) ? list : []).flatMap((json) => {
      try { return [fromJson(json as string)] } catch { return [] }
    })
  } else {
    all = await idbGetAll(await openDb())
  }
  return all.sort((a, b) => b.openedAt - a.openedAt)
}

/** The saved edits of the photo with this name (and size, when known). */
export async function getRecentFile(fileName: string, fileSize?: number): Promise<RecentFile | undefined> {
  if (nativeSaves()) return getSaved(fileName, fileSize)
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(fileName)
    req.onsuccess = () => resolve(req.result as RecentFile | undefined)
    req.onerror = () => reject(req.error)
  })
}

/** Updates the saved settings of an existing entry; false if there is none. */
export async function updateRecentFileSettings(
  fileName: string,
  fileSize: number | undefined,
  settings: Settings,
): Promise<boolean> {
  const existing = await getRecentFile(fileName, fileSize)
  if (existing) await saveRecentFile({ ...existing, ...settings })
  return !!existing
}

/** Forgets a photo's saved edits (in the Mac app, its save file goes to the Trash). */
export async function deleteRecentFile(fileName: string, fileSize?: number): Promise<void> {
  if (nativeSaves()) {
    await callSaves({ op: 'trash', file: saveName(fileName, fileSize) })
    return
  }
  const db = await openDb()
  await idbDelete(db, fileName)
}

/**
 * Mac and iPhone app: opens the saved photo from where it is, with its edits.
 * If it isn't there (or, on iPhone, the save never recorded a copy), the app
 * says so and asks for the photo again. False if this isn't the app, or on
 * the Mac when the entry has no path. The Mac's arrow keys then go through
 * `list` (paths), or through the photo's folder if it's empty.
 */
export function openSavedPhoto(entry: Pick<RecentFile, 'fileName' | 'path'>, list: string[] = []): boolean {
  const ios = window.__rawRushApp?.platform === 'ios'
  if (!nativeSaves() || (!entry.path && !ios)) return false
  callSaves({ op: 'open', path: entry.path ?? '', list })
    .catch((e) => alert(`Couldn’t open ${entry.fileName}: ${e instanceof Error ? e.message : e}`))
  return true
}

/** The Mac app can rename photo files (the iPhone's are copies of those in Photos). */
export const canRename = (): boolean => !!nativeSaves() && !!window.__rawRushApp?.rename

/**
 * Renames a photo's file, with its saved edits and like; `to` is without the
 * extension, which stays. Answers its new file name.
 */
export async function renamePhotoFile(photo: Pick<RecentFile, 'fileName' | 'fileSize' | 'path'>, to: string): Promise<string> {
  const reply = await callSaves({ op: 'rename', file: saveName(photo.fileName, photo.fileSize), path: photo.path, to })
  return (reply as { fileName: string }).fileName
}

/** Copies a photo's file next to it, with its saved edits; the app then opens the copy (Mac, as renaming). */
export async function duplicatePhotoFile(photo: Pick<RecentFile, 'fileName' | 'fileSize' | 'path'>): Promise<void> {
  await callSaves({ op: 'duplicate', file: saveName(photo.fileName, photo.fileSize), path: photo.path })
}

export async function getFileFromHandle(handle: FileSystemFileHandle): Promise<File | null> {
  try {
    if (typeof (handle as unknown as Record<string, unknown>).queryPermission === 'function') {
      const anyHandle = handle as unknown as {
        queryPermission(d: { mode: string }): Promise<string>
        requestPermission(d: { mode: string }): Promise<string>
      }
      const perm = await anyHandle.queryPermission({ mode: 'read' })
      if (perm !== 'granted') {
        const newPerm = await anyHandle.requestPermission({ mode: 'read' })
        if (newPerm !== 'granted') return null
      }
    }
    return handle.getFile()
  } catch {
    return null
  }
}
