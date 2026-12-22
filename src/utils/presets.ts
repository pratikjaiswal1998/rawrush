import { useEditorStore } from '../state/editor-store'
import { DEFAULT_ADJUSTMENTS, type GlobalAdjustments } from '../state/types'
import { DEFAULT_MASK_ADJUSTMENTS, type Mask } from '../masks/types'
import { updateRecentFileSettings, type RecentFile } from './recent-files'

// A photo's look, without what belongs to that photo alone (its rotation):
// what Copy settings copies, Paste settings applies and a preset holds.
export interface LookSettings {
  adjustments: GlobalAdjustments
  masks: Mask[]
}

/** A saved look. In the Mac app, a `<name>.json` file in Documents › RawRush presets. */
export interface Preset extends LookSettings {
  name: string
}

// What a preset file holds. `app`/`kind` mark it as RawRush's; any file
// with adjustments (and optionally masks) in that folder loads as one.
interface PresetFile extends LookSettings {
  app: 'RawRush'
  kind: 'preset'
  version: 1
}

const CLIPBOARD_KEY = 'rawrush-copied-settings'
const PRESETS_KEY = 'rawrush-presets' // browser only

const nativeSaves = () => window.webkit?.messageHandlers?.rawRushSaves

let maskSerial = 0

/** A complete, independent copy, with defaults filled in and fresh mask ids. */
function cleanLook(look: Partial<LookSettings>, freshIds: boolean): LookSettings {
  const adjustments = { ...DEFAULT_ADJUSTMENTS, ...(look.adjustments ?? {}) }
  adjustments.hslHue = [...adjustments.hslHue]
  adjustments.hslSaturation = [...adjustments.hslSaturation]
  adjustments.hslLuminance = [...adjustments.hslLuminance]
  const masks = (Array.isArray(look.masks) ? look.masks : []).map((m) => {
    const a = { ...DEFAULT_MASK_ADJUSTMENTS, ...m.adjustments }
    return {
      ...m,
      id: freshIds ? `mask_${Date.now()}_${maskSerial++}` : m.id,
      enabled: m.enabled ?? true,
      shape: { ...m.shape },
      adjustments: { ...a, hslHue: [...a.hslHue], hslSaturation: [...a.hslSaturation], hslLuminance: [...a.hslLuminance] },
    }
  })
  return { adjustments, masks }
}

function parseLook(json: string): LookSettings | null {
  try {
    const value = JSON.parse(json) as Partial<LookSettings>
    if (!value || typeof value !== 'object' || typeof value.adjustments !== 'object') return null
    return cleanLook(value, false)
  } catch {
    return null
  }
}

const currentLook = (): LookSettings => {
  const { adjustments, masks } = useEditorStore.getState()
  return cleanLook({ adjustments, masks }, false)
}

// ---- Copy / paste

// The copied look is kept in localStorage, so it stays copied while browsing
// to other photos and after the app restarts.
let copied: { look: LookSettings; from: string | null } | null | undefined

export function getCopiedSettings(): { look: LookSettings; from: string | null } | null {
  if (copied === undefined) {
    copied = null
    try {
      const raw = localStorage.getItem(CLIPBOARD_KEY)
      const value = raw ? JSON.parse(raw) as { look: LookSettings; from: string | null } : null
      const look = value && parseLook(JSON.stringify(value.look))
      if (look) copied = { look, from: value.from ?? null }
    } catch { /* nothing copied */ }
  }
  return copied
}

function setCopied(look: LookSettings, from: string | null): void {
  copied = { look, from }
  try { localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(copied)) } catch { /* in memory only */ }
}

/** Copies the open photo's settings. */
export function copyCurrentSettings(): void {
  setCopied(currentLook(), useEditorStore.getState().fileName)
}

/** Copies a Recent photo's saved settings. */
export function copySavedSettings(entry: RecentFile): void {
  setCopied(cleanLook(entry, false), entry.fileName)
}

/** Gives the open photo this look, as one step that Undo takes back. Its rotation stays. */
export function applyLook(look: LookSettings): void {
  const store = useEditorStore.getState()
  if (store.originalImage) store.applyLook(cleanLook(look, true))
}

/** Pastes the copied settings onto the open photo; false if nothing is copied. */
export function pasteSettings(): boolean {
  const c = getCopiedSettings()
  if (!c) return false
  applyLook(c.look)
  return true
}

/** Pastes the copied settings into a Recent photo's saved edits (its rotation stays). */
export async function pasteSettingsInto(entry: RecentFile): Promise<boolean> {
  const c = getCopiedSettings()
  if (!c) return false
  const look = cleanLook(c.look, true)
  const s = useEditorStore.getState()
  // The photo on screen: paste there, so the open editor doesn't save over it.
  if (s.originalImage && s.fileName === entry.fileName) {
    applyLook(look)
    return true
  }
  return updateRecentFileSettings(entry.fileName, entry.fileSize, { ...look, rotation: entry.rotation })
}

// ---- Presets

function browserPresets(): Preset[] {
  try {
    const list = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? '[]') as Preset[]
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

const byName = (a: Preset, b: Preset) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })

export async function listPresets(): Promise<Preset[]> {
  const native = nativeSaves()
  if (!native) return browserPresets().sort(byName)
  const list = await native.postMessage({ op: 'presetList' })
  const presets = (Array.isArray(list) ? list : []).flatMap((json) => {
    const look = typeof json === 'string' ? parseLook(json) : null
    const name = look && (JSON.parse(json as string) as { name?: unknown }).name
    return look && typeof name === 'string' ? [{ name, ...look }] : []
  })
  return presets.sort(byName)
}

/** Saves the open photo's settings as a preset with this name (replacing one with the same name). */
export async function saveCurrentAsPreset(name: string): Promise<void> {
  name = name.trim()
  if (!name) throw new Error('A preset needs a name.')
  await savePreset({ name, ...currentLook() })
}

export async function savePreset({ name, adjustments, masks }: Preset): Promise<void> {
  const look = { adjustments, masks }
  const native = nativeSaves()
  if (native) {
    const file: PresetFile = { app: 'RawRush', kind: 'preset', version: 1, ...look }
    await native.postMessage({ op: 'presetPut', file: name, json: JSON.stringify(file, null, 1) })
    return
  }
  const list = browserPresets().filter((p) => p.name !== name)
  list.push({ name, ...look })
  localStorage.setItem(PRESETS_KEY, JSON.stringify(list))
}

export async function deletePreset(name: string): Promise<void> {
  const native = nativeSaves()
  if (native) {
    await native.postMessage({ op: 'presetTrash', file: name })
    return
  }
  localStorage.setItem(PRESETS_KEY, JSON.stringify(browserPresets().filter((p) => p.name !== name)))
}

/** Mac app: shows the presets folder in Finder. False elsewhere. */
export function revealPresetsFolder(): boolean {
  const native = nativeSaves()
  if (!native) return false
  void native.postMessage({ op: 'presetReveal' })
  return true
}
