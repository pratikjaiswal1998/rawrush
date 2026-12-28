import { SORT_LABELS, setSort, useSortStore, type SortedList, type SortOrder } from '../state/sort-store'

/** The order of the Recent or the Liked list. */
export function SortSelect({ list }: { list: SortedList }) {
  const order = useSortStore((s) => s[list])
  return (
    <label className="list-sort">
      Sort by
      <select value={order} onChange={(e) => { setSort(list, e.target.value as SortOrder); e.target.blur() }}>
        {Object.entries(SORT_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  )
}
