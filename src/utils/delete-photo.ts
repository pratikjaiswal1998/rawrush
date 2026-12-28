import { create } from 'zustand'
import { useEditorStore } from '../state/editor-store'
import { likeKey, loadLikes } from '../state/likes-store'
import { persistCurrentEdits } from './recent-edits'
import { useShareProgress } from './share'

// Deleting the open photo (Mac app): the app asks whether to only remove it
// from RawRush or to move its file to the Trash (`EditSaves` in macos/main.swift),
// then shows the folder's next photo.

type Choice = 'remove' | 'trash' | 'cancel'

const native = () => window.webkit?.messageHandlers?.rawRushSaves

/** Only the Mac app knows where a photo's file is. */
export const canDelete = (): boolean => !!window.webkit?.messageHandlers?.rawEditorBrowse && !!native()

/** True while a photo is being deleted, or the app is asking about it. */
export const useDeleting = create<{ busy: boolean }>()(() => ({ busy: false }))

/** The trash button and the D key. */
export async function deletePhoto(): Promise<void> {
  const { fileName, fileSize, originalImage } = useEditorStore.getState()
  if (!canDelete() || !fileName || fileSize === null || !originalImage) return
  if (useDeleting.getState().busy || useShareProgress.getState().progress) return
  useDeleting.setState({ busy: true })
  const file = likeKey({ fileName, fileSize })
  const isOpen = () => {
    const s = useEditorStore.getState()
    return s.fileName === fileName && s.fileSize === fileSize
  }
  let forgotten = false
  try {
    const how = (await native()!.postMessage({ op: 'photoDeleteAsk', file })) as Choice
    if (how === 'cancel') return
    if (isOpen()) {
      // Finish any save under way, then let go of the photo's name, so that
      // autosave can't write its edits again once they're gone. The photo
      // stays on screen until the next one is ready.
      await persistCurrentEdits().catch(() => {})
      if (isOpen()) {
        useEditorStore.setState({ fileName: null, fileSize: null })
        forgotten = true
      }
    }
    await native()!.postMessage({ op: 'photoDelete', file, how })
    await loadLikes().catch(() => {})
  } catch (e) {
    // Still there: it's the open photo again, unless another one came up.
    if (forgotten && useEditorStore.getState().fileName === null) useEditorStore.setState({ fileName, fileSize })
    alert(`Couldn’t delete ${fileName}: ${e instanceof Error ? e.message : e}`)
  } finally {
    useDeleting.setState({ busy: false })
  }
}

/** The app calls this when the deleted photo was the last one in its folder. */
export function closeDeletedPhoto(): void {
  const s = useEditorStore.getState()
  if (s.fileName === null) s.closeImage()
}
