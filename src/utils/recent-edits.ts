import { useEditorStore } from '../state/editor-store'
import { saveRecentFile, updateRecentFileSettings } from './recent-files'
import type { EditorStore } from '../state/editor-store'

// Settings of the current photo as they were right after it loaded. Photos
// reached by arrow-key browsing get a Recent entry only once they're edited,
// so stepping through a folder doesn't push edited photos out of Recent.
let baseline: string | null = null

const settingsKey = (s: EditorStore) =>
  JSON.stringify([s.fileName, s.fileSize, s.adjustments, s.masks, s.rotation])

/** Call right after a photo is loaded or restored. */
export function markEditBaseline(): void {
  baseline = settingsKey(useEditorStore.getState())
}

/**
 * Saves the current photo's settings to its Recent entry, creating the entry
 * if the photo has none yet and was changed since it loaded.
 *
 * Also right after the page was loaded again, e.g. because iOS ended it to
 * free memory: the photo is gone then, but the session still has its settings,
 * and they can be newer than the entry, which is saved 2 s after a change.
 */
export async function persistCurrentEdits(): Promise<void> {
  const s = useEditorStore.getState()
  if (!s.fileName) return
  const settings = { adjustments: s.adjustments, masks: s.masks, rotation: s.rotation }
  const fileSize = s.fileSize ?? undefined
  if (await updateRecentFileSettings(s.fileName, fileSize, settings)) return
  if (!s.originalImage || baseline === settingsKey(s)) return
  await saveRecentFile({ fileName: s.fileName, fileSize, openedAt: Date.now(), handle: null, ...settings })
}
