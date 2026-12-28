import { useEditorStore } from '../state/editor-store'
import { likeKey } from '../state/likes-store'
import { SORT_LABELS, arrowKeyList, setSort, useSortStore, type SortedList, type SortOrder } from '../state/sort-store'

type Photo = { fileName: string; fileSize?: number; path?: string }

/** The order of the Recent or the Liked list, whose photos are `photos`. */
export function SortSelect({ list, photos }: { list: SortedList; photos: Photo[] }) {
  const order = useSortStore((s) => s[list])
  const choose = (next: SortOrder) => {
    setSort(list, next)
    // The arrow keys follow it at once if the open photo is in the list.
    const open = likeKey(useEditorStore.getState())
    if (!photos.some((p) => likeKey(p) === open)) return
    window.webkit?.messageHandlers?.rawEditorBrowse?.postMessage({ list: arrowKeyList(photos, next) })
  }
  return (
    <label className="list-sort">
      Sort by
      <select value={order} onChange={(e) => { choose(e.target.value as SortOrder); e.target.blur() }}>
        {Object.entries(SORT_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  )
}
