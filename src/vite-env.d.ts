/// <reference types="vite/client" />

declare module '*.glsl?raw' {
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
  __rawEditorOpenURL?: (url: string, name: string, browse: boolean) => Promise<void>
}

// Only inside the native macOS wrapper: arrow keys ask it for the previous
// (-1) or next (1) photo in the current photo's folder, and rawRushSaves reads
// and writes the save files in Documents › RawRush saves (recent-files.ts).
interface Window {
  webkit?: {
    messageHandlers?: {
      rawEditorBrowse?: { postMessage: (step: number) => void }
      rawRushSaves?: { postMessage: (message: object) => Promise<unknown> }
    }
  }
}

// Set by Canvas; called by the native macOS wrapper's View menu.
interface Window {
  __rawEditorZoom?: (action: 'in' | 'out' | 'fit') => void
}
