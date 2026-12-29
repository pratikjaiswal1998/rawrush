import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { canRename, type RecentFile } from '../utils/recent-files'
import { askRename } from '../state/rename-store'
import { duplicatePhoto } from '../utils/recent-edits'
import { useEditorStore } from '../state/editor-store'
import {
  applyLook,
  copyCurrentSettings,
  copySavedSettings,
  deletePreset,
  getCopiedSettings,
  listPresets,
  pasteSettings,
  pasteSettingsInto,
  revealPresetsFolder,
  saveCurrentAsPreset,
  savePreset,
  type Preset,
} from '../utils/presets'

export type SettingsMenuTarget = { kind: 'photo' } | { kind: 'recent'; entry: RecentFile }

export interface SettingsMenuState {
  x: number
  y: number
  target: SettingsMenuTarget
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const shortcut = (key: string) => (isMac ? `⌘${key}` : `Ctrl+${key}`)
const isIOS = () => window.__rawRushApp?.platform === 'ios'

/**
 * A photo's settings menu, from a right-click (two-finger click) or, by touch,
 * the ⋯ button: Copy Settings and Paste Settings, one above the other, and on
 * the open photo, Reset and presets too.
 */
export function SettingsMenu({ menu, onClose, onChanged }: {
  menu: SettingsMenuState
  onClose: () => void
  /** A Recent photo's saved edits changed (pasted into). */
  onChanged?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: menu.x, top: menu.y })
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  // Deleted ones stay in the list, with an Undo, until the menu closes.
  const [presets, setPresets] = useState<(Preset & { deleted?: boolean })[] | null>(null)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const duplicating = useRef(false) // a double click makes one copy
  const onPhoto = menu.target.kind === 'photo'
  const copied = getCopiedSettings()

  // Keep the menu on screen.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4)),
    })
  }, [menu.x, menu.y, naming, presetsOpen, presets])

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
    }
    const onBlur = () => { if (!isIOS()) onClose() } // there, the keyboard for a preset's name resizes the window
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onBlur)
    }
  }, [onClose])

  useEffect(() => {
    if (onPhoto) listPresets().then(setPresets, () => setPresets([]))
  }, [onPhoto])

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e))

  const copy = () => {
    if (menu.target.kind === 'photo') copyCurrentSettings()
    else copySavedSettings(menu.target.entry)
    onClose()
  }

  const paste = async () => {
    try {
      if (menu.target.kind === 'photo') pasteSettings()
      else if (await pasteSettingsInto(menu.target.entry)) onChanged?.()
      onClose()
    } catch (e) { fail(e) }
  }

  const save = async () => {
    try {
      await saveCurrentAsPreset(name)
      onClose()
    } catch (e) { fail(e) }
  }

  const setDeleted = async (preset: Preset, deleted: boolean) => {
    try {
      if (deleted) await deletePreset(preset.name)
      else await savePreset(preset)
      setPresets((list) => list && list.map((p) => (p.name === preset.name ? { ...p, deleted } : p)))
    } catch (err) { fail(err) }
  }

  const duplicate = async () => {
    const { fileName, fileSize } = useEditorStore.getState()
    const photo = menu.target.kind === 'recent' ? menu.target.entry : fileName ? { fileName, fileSize: fileSize ?? undefined } : null
    if (!photo || duplicating.current) return
    duplicating.current = true
    try {
      await duplicatePhoto(photo)
      onChanged?.()
      onClose()
    } catch (e) { fail(e) } finally { duplicating.current = false }
  }

  const pastedFrom = copied?.from ? `from ${copied.from}` : null

  return (
    <div
      ref={ref}
      className="ctx-menu"
      style={pos}
      role="menu"
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}
    >
      {naming ? (
        <form className="ctx-name" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <span className="ctx-name-label">Save settings as preset</span>
          <input
            autoFocus
            className="ctx-name-input"
            placeholder="Preset name"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="ctx-name-actions">
            <button type="button" className="ctx-btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="ctx-btn ctx-btn--primary" disabled={!name.trim()}>Save</button>
          </div>
          {error && <span className="ctx-error">{error}</span>}
        </form>
      ) : (
        <>
          <button className="ctx-item" role="menuitem" onClick={copy}>
            <span>Copy Settings</span>
            {onPhoto && <span className="ctx-key">{shortcut('C')}</span>}
          </button>
          <button className="ctx-item" role="menuitem" disabled={!copied} onClick={() => void paste()}
            title={pastedFrom ?? 'Copy a photo’s settings first'}>
            <span className="ctx-label">
              Paste Settings
              {pastedFrom && <span className="ctx-sub">{pastedFrom}</span>}
            </span>
            {onPhoto && <span className="ctx-key">{shortcut('V')}</span>}
          </button>
          {canRename() && (
            <button className="ctx-item" role="menuitem" onClick={() => void duplicate()}
              title="Makes a copy of the photo, with its edits, and opens it">
              <span>Duplicate</span>
            </button>
          )}
          {canRename() && (
            <button className="ctx-item" role="menuitem" onClick={() => {
              const { fileName, fileSize } = useEditorStore.getState()
              if (menu.target.kind === 'recent') askRename(menu.target.entry, onChanged)
              else if (fileName) askRename({ fileName, fileSize: fileSize ?? undefined })
              onClose()
            }}>
              <span>Rename…</span>
            </button>
          )}
          {onPhoto && (
            <>
              <button className="ctx-item" role="menuitem" onClick={() => { useEditorStore.getState().resetAdjustments(); onClose() }}>
                <span>Reset Adjustments</span>
                <span className="ctx-key">R</span>
              </button>
              <div className="ctx-sep" />
              <button className="ctx-item" role="menuitem" onClick={() => { setNaming(true); setError(null) }}>
                <span>Save Settings as Preset…</span>
              </button>
              <div
                className="ctx-item ctx-item--sub"
                role="menuitem"
                aria-haspopup="menu"
                onMouseEnter={() => setPresetsOpen(true)}
                onMouseLeave={() => setPresetsOpen(false)}
                onClick={() => setPresetsOpen(true)}
              >
                <span>Presets</span>
                <span className="ctx-arrow">▸</span>
                {presetsOpen && (
                  <div className={`ctx-menu ctx-submenu${pos.left + 460 > window.innerWidth ? ' ctx-submenu--left' : ''}`} role="menu">
                    {presets === null ? (
                      <div className="ctx-empty">Loading…</div>
                    ) : presets.length === 0 ? (
                      <div className="ctx-empty">No presets yet</div>
                    ) : (
                      presets.map((p) => p.deleted ? (
                        <div key={p.name} className="ctx-preset ctx-preset--deleted">
                          <span className="ctx-item"><span className="ctx-preset-name">{p.name}</span></span>
                          <button className="undo-btn" onClick={(e) => { e.stopPropagation(); void setDeleted(p, false) }}>Undo</button>
                        </div>
                      ) : (
                        <div key={p.name} className="ctx-preset">
                          <button className="ctx-item" role="menuitem" title={`Apply “${p.name}”`}
                            onClick={(e) => { e.stopPropagation(); applyLook(p); onClose() }}>
                            <span className="ctx-preset-name">{p.name}</span>
                          </button>
                          <button className="ctx-preset-del" title={`Delete “${p.name}”`} aria-label={`Delete ${p.name}`}
                            onClick={(e) => { e.stopPropagation(); void setDeleted(p, true) }}>×</button>
                        </div>
                      ))
                    )}
                    {window.webkit?.messageHandlers?.rawRushSaves && !isIOS() && (
                      <>
                        <div className="ctx-sep" />
                        <button className="ctx-item" role="menuitem"
                          onClick={(e) => { e.stopPropagation(); revealPresetsFolder(); onClose() }}>
                          <span>Show Presets Folder</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
          {error && <span className="ctx-error">{error}</span>}
        </>
      )}
    </div>
  )
}
