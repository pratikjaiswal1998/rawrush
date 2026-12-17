import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { getPipeline } from './components/Canvas'
import { GpuPipeline } from './engine/gpu-pipeline'
import { RenderPipeline } from './engine/pipeline'
import { useEditorStore } from './state/editor-store'
import { useHdrStore } from './state/hdr-store'
import './index.css'

// Test hook: the Mac app's test runs (`--snapshot`) can reach the editor
// state from `--eval` scripts.
if (window.__rawRushTest) {
  window.__rawRushDebug = {
    editor: useEditorStore,
    hdr: useHdrStore,
    renderer: getPipeline,
    // Extra renderers on their own canvases, to compare the two
    makeWebGL: (canvas: HTMLCanvasElement) => new RenderPipeline(canvas),
    makeWebGPU: (canvas: HTMLCanvasElement) => GpuPipeline.create(canvas),
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
