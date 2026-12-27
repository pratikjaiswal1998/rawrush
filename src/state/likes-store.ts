import { create } from 'zustand'
import { useEditorStore } from './editor-store'

/** A photo the user liked, from any folder. Name and size tell photos apart, as for saved edits. */
export interface LikedPhoto {
  fileName: string
  fileSize: number
  likedAt: number // ms timestamp
  path?: string   // where the photo is (added by the app: apple/Shared/LikedPhotos.swift)
}

interface LikesState {
  /** Every liked photo, the one liked last first. */
  photos: LikedPhoto[]
  /** Mac app: the arrow keys show only the folder's liked photos. */
  onlyLiked: boolean
  setOnlyLiked: (on: boolean) => void
}

export const useLikesStore = create<LikesState>()((set) => ({
  photos: [],
  onlyLiked: false,
  setOnlyLiked: (onlyLiked) => set({ onlyLiked }),
}))

const native = () => window.webkit?.messageHandlers?.rawRushSaves

/** Likes are kept by the Mac and iPhone apps (Documents › RawRush likes). */
export const canLike = (): boolean => !!native()

export const likeKey = (p: { fileName: string | null; fileSize?: number | null }): string => `${p.fileName} [${p.fileSize}]`

export const isLiked = (photos: LikedPhoto[], photo: { fileName: string | null; fileSize?: number | null }): boolean =>
  photos.some((p) => likeKey(p) === likeKey(photo))

// Changes run one after another, so quick taps can't cross.
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job)
  queue = run.catch(() => {})
  return run
}

const newestFirst = (photos: LikedPhoto[]) => photos.sort((a, b) => b.likedAt - a.likedAt)

/** Reads the liked photos from the app. */
export function loadLikes(): Promise<void> {
  return inTurn(async () => {
    const list = await native()?.postMessage({ op: 'likeList' })
    const photos = (Array.isArray(list) ? list : []).flatMap((json) => {
      try { return [JSON.parse(json as string) as LikedPhoto] } catch { return [] }
    })
    useLikesStore.setState({ photos: newestFirst(photos) })
  })
}

/** Likes a photo, or takes the like back. */
export async function setLiked(photo: LikedPhoto, liked: boolean): Promise<void> {
  const file = likeKey(photo)
  const without = () => useLikesStore.getState().photos.filter((p) => likeKey(p) !== file)
  // The heart answers at once; the app's list corrects it if saving fails.
  useLikesStore.setState({ photos: liked ? newestFirst([photo, ...without()]) : without() })
  try {
    await inTurn(async () => {
      if (!liked) {
        await native()!.postMessage({ op: 'likeRemove', file })
        useLikesStore.setState({ photos: without() })
        return
      }
      const json = await native()!.postMessage({ op: 'likePut', file, json: JSON.stringify(photo) })
      const saved = JSON.parse(json as string) as LikedPhoto // with its path
      useLikesStore.setState({ photos: newestFirst([saved, ...without()]) })
    })
  } catch (e) {
    await loadLikes().catch(() => {})
    alert(`Couldn’t ${liked ? 'like' : 'unlike'} ${photo.fileName}: ${e instanceof Error ? e.message : e}`)
  }
}

/** The heart button and the L key: likes the open photo, or takes it back. */
export function toggleLike(): void {
  const { fileName, fileSize, originalImage } = useEditorStore.getState()
  if (!canLike() || !fileName || fileSize === null || !originalImage) return
  const photo = { fileName, fileSize, likedAt: Date.now() }
  void setLiked(photo, !isLiked(useLikesStore.getState().photos, photo))
}
