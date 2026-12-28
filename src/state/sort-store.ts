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

/** A sorted copy; `time` is when a photo was opened or liked. Same names: the newest first. */
export function sorted<T extends { fileName: string }>(photos: T[], order: SortOrder, time: (photo: T) => number): T[] {
  const byName = order === 'name' ? 1 : order === 'name-desc' ? -1 : 0
  const byTime = order === 'oldest' ? 1 : -1
  return [...photos].sort((a, b) => byName * names.compare(a.fileName, b.fileName) || byTime * (time(a) - time(b)))
}
