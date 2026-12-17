import { useEditorStore } from '../state/editor-store'
import { saveRecentFile, updateRecentFileSettings } from './recent-files'
import type { EditorStore } from '../state/editor-store'

// Settings of the current photo as they were right after it loaded. Photos
// reached by arrow-key browsing get a Recent entry only once they're edited,
// so stepping through a folder doesn't push edited photos out of Recent.
let baseline: { fileName: string; fileSize?: number; key: string } | null = null

const settingsKey = (s: EditorStore) =>
  JSON.stringify({ adjustments: s.adjustments, masks: s.masks, rotation: s.rotation })

/** Call right after a photo is loaded or restored; fileSize is its file's size in bytes. */
export function markEditBaseline(fileSize?: number): void {
  const s = useEditorStore.getState()
  baseline = s.fileName ? { fileName: s.fileName, fileSize, key: settingsKey(s) } : null
}

/**
 * Saves the current photo's settings to its Recent entry, creating the entry
 * if the photo has none yet and was changed since it loaded.
 */
export async function persistCurrentEdits(): Promise<void> {
  const s = useEditorStore.getState()
  if (!s.fileName || !s.originalImage) return
  const settings = { adjustments: s.adjustments, masks: s.masks, rotation: s.rotation }
  const fileSize = baseline?.fileName === s.fileName ? baseline.fileSize : undefined
  if (await updateRecentFileSettings(s.fileName, fileSize, settings)) return
  if (baseline?.fileName === s.fileName && baseline.key === settingsKey(s)) return
  await saveRecentFile({ fileName: s.fileName, fileSize, openedAt: Date.now(), handle: null, ...settings })
}
