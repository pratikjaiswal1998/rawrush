// The iPhone app picks photos itself (Photos or Files), so a ProRAW or HDR
// photo arrives as the original file: a web file input on iOS hands the page
// a JPEG copy instead. The app then opens the photo through
// window.__rawEditorOpenURL, like a photo opened from Finder on the Mac.

/** Running in an app that shows its own photo picker (the iPhone app). */
export const canPickNatively = (): boolean => !!window.__rawRushApp?.pick

/** Asks the app to show its picker; the photo arrives later, if one is picked. */
export function pickNatively(): void {
  const handler = (window as unknown as { webkit?: { messageHandlers?: Record<string, { postMessage(body: unknown): void }> } })
    .webkit?.messageHandlers?.rawRushPick
  handler?.postMessage(null)
}
