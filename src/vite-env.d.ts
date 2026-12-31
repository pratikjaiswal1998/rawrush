/// <reference types="vite/client" />

declare module '*.glsl?raw' {
  const content: string
  export default content
}

declare module '*.wgsl?raw' {
  const content: string
  export default content
}

// File System Access API — expose showOpenFilePicker as optional on window
// (TS DOM lib declares it as a global function, not as an optional Window property)
interface Window {
  showOpenFilePicker?: typeof showOpenFilePicker
}

// Set by the Toolbar; called by the native macOS wrapper to open a file it
// serves at `url` (from Finder, or the next/previous photo with `browse`).
interface Window {
  __rawEditorOpenURL?: (url: string, name: string, browse: boolean, viewer?: boolean) => Promise<void>
  // The photo just deleted was its folder's last one (delete-photo.ts).
  __rawEditorClosePhoto?: () => void
}

// Only inside the native macOS wrapper: arrow keys ask it for the previous
// (-1) or next (1) photo in the current photo's folder, or liked photo there,
// or in `list` (paths); a `list` without a step is the one to go through next.
// and rawRushSaves reads and writes the save files in Documents › RawRush saves
// (recent-files.ts) and the likes (likes-store.ts).
interface Window {
  webkit?: {
    messageHandlers?: {
      rawEditorBrowse?: { postMessage: (message: { step: number; likedOnly: boolean; list?: string[] } | { list: string[] }) => void }
      rawRushSaves?: { postMessage: (message: object) => Promise<unknown> }
    }
  }
}

// Set by Canvas; called by the native macOS wrapper's View menu.
interface Window {
  __rawEditorZoom?: (action: 'in' | 'out' | 'fit') => void
}

// Set by the native macOS wrapper before it passes on a scroll: what it comes
// from, which wheel events don't say (Canvas.tsx, scrollSource).
interface Window {
  __rawRushScroll?: 'fingers' | 'wheel' | 'smooth'
}

// Set by the native macOS wrapper before the page loads: what it can do for
// the page (native-decode.ts), and how far above SDR white the window's
// screen can show (1 = SDR only), updated with a 'rawrush-screen' event.
interface Window {
  // What the native app offers (macos/main.swift, ios/RawRush): pick = its own photo picker (iPhone);
  // rename = it can rename photo files (Mac);
  // startInViewer = launched to open photos from Finder (Mac).
  __rawRushApp?: { decode: boolean; hdrExport: boolean; share?: boolean; video?: boolean; pick?: boolean; rename?: boolean; platform?: 'mac' | 'ios'; startInViewer?: boolean }
  __rawRushScreenInfo?: { headroom: number }
  __rawRushGpuError?: string
  // Test runs (--snapshot) only: the editor state for --eval scripts (main.tsx).
  __rawRushTest?: boolean
  __rawRushDebug?: Record<string, unknown>
}
