import { create } from 'zustand'
import type { RecentFile } from '../utils/recent-files'

type Photo = Pick<RecentFile, 'fileName' | 'fileSize' | 'path'>

/** The photo the rename dialog is open for, and what to do once it's renamed. */
export const useRenameStore = create<{ photo: Photo | null; onRenamed?: () => void }>()(() => ({ photo: null }))

/** Opens the rename dialog for a photo. */
export const askRename = (photo: Photo, onRenamed?: () => void): void => useRenameStore.setState({ photo, onRenamed })
