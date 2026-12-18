import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RecentFile } from '../utils/recent-files'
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

/**
 * The right-click (two-finger click) menu on a photo: Copy Settings and Paste
 * Settings, one above the other, and on the open photo, presets too.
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
  const [presets, setPresets] = useState<Preset[] | null>(null)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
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
  }, [menu.x, menu.y, naming])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
    }
    const onBlur = () => onClose()
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onBlur)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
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

  const remove = async (preset: Preset, e: React.MouseEvent) => {
    e.stopPropagation()
    try {
      await deletePreset(preset.name)
      setPresets(await listPresets())
    } catch (err) { fail(err) }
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
          {onPhoto && (
            <>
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
                <span className="ctx-key">▸</span>
                {presetsOpen && (
                  <div className={`ctx-menu ctx-submenu${pos.left + 460 > window.innerWidth ? ' ctx-submenu--left' : ''}`} role="menu">
                    {presets === null ? (
                      <div className="ctx-empty">Loading…</div>
                    ) : presets.length === 0 ? (
                      <div className="ctx-empty">No presets yet</div>
                    ) : (
                      presets.map((p) => (
                        <div key={p.name} className="ctx-preset">
                          <button className="ctx-item" role="menuitem" title={`Apply “${p.name}”`}
                            onClick={(e) => { e.stopPropagation(); applyLook(p); onClose() }}>
                            <span className="ctx-preset-name">{p.name}</span>
                          </button>
                          <button className="ctx-preset-del" title={`Delete “${p.name}”`}
                            onClick={(e) => void remove(p, e)}>×</button>
                        </div>
                      ))
                    )}
                    {window.webkit?.messageHandlers?.rawRushSaves && (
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
