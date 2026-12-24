import type { PointerEvent, ReactNode } from 'react'
import { useEditorStore } from '../state/editor-store'
import type { AdjustmentTab } from '../state/types'

/**
 * A section of the sidebar. There are no tabs there: the section in use is the
 * active one, so a look's handles leave the photo when another one is used, as
 * they do in the bottom panel.
 */
export function SidebarSection({ tab, title, children }: { tab: AdjustmentTab; title: string; children: ReactNode }) {
  const setActiveTab = useEditorStore((s) => s.setActiveTab)

  // A finger counts when it's lifted: one that scrolls ends in a pointercancel.
  const use = (e: PointerEvent) => {
    if ((e.type === 'pointerdown') === (e.pointerType === 'mouse')) setActiveTab(tab)
  }

  return (
    <div onPointerDown={use} onPointerUp={use}>
      <span className="sidebar-section-header">{title}</span>
      {children}
    </div>
  )
}
