import { create } from 'zustand'

// The order of Recent's two lists, each with its own, kept between launches.

export type SortOrder = 'newest' | 'oldest' | 'name' | 'name-desc'
export type SortedList = 'recent' | 'liked'

export const SORT_LABELS: Record<SortOrder, string> = {
  newest: 'Time: newest first',
  oldest: 'Time: oldest first',
  name: 'Name: A to Z',
  'name-desc': 'Name: Z to A',
}

const KEY = 'rawrush-list-sort'

function load(): Record<SortedList, SortOrder> {
  const order = { recent: 'newest', liked: 'newest' } as Record<SortedList, SortOrder>
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>
    for (const list of ['recent', 'liked'] as const) {
      if (Object.hasOwn(SORT_LABELS, kept[list] ?? '')) order[list] = kept[list] as SortOrder
    }
  } catch { /* the usual order */ }
  return order
}

export const useSortStore = create<Record<SortedList, SortOrder>>()(() => load())

export function setSort(list: SortedList, order: SortOrder): void {
  useSortStore.setState({ [list]: order })
  try { localStorage.setItem(KEY, JSON.stringify(useSortStore.getState())) } catch { /* until the app quits */ }
}

// Like Finder: ignores case, and photo 2 comes before photo 10.
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// 03 and 3 are the same number: 03 first.
const compareNames = (a: string, b: string) => names.compare(a, b) || a.localeCompare(b)

const stem = (fileName: string) => fileName.replace(/(.)\.[^.]*$/, '$1')

/**
 * A sorted copy; `time` is when a photo was opened or liked. Names compare
 * without the file type: 01.png, 02.jpg, 04.png. Same names: the newest first.
 */
export function sorted<T extends { fileName: string }>(photos: T[], order: SortOrder, time: (photo: T) => number): T[] {
  const byName = order === 'name' ? 1 : order === 'name-desc' ? -1 : 0
  const byTime = order === 'oldest' ? 1 : -1
  return [...photos].sort((a, b) => byName * compareNames(stem(a.fileName), stem(b.fileName)) || byTime * (time(a) - time(b)))
}

/**
 * The paths the Mac app's arrow keys go through for a list in this order: the
 * whole list, from any folder, when it's sorted by name. Sorted by time, they
 * stay in the open photo's folder.
 */
export function arrowKeyList(photos: { fileName: string; path?: string }[], order: SortOrder): string[] {
  if (order !== 'name' && order !== 'name-desc') return []
  return sorted(photos, order, () => 0).flatMap((p) => p.path ?? [])
}
