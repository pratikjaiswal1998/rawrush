import type { Qualifier } from '../state/types'

/** How far the edges of a qualifier's ranges fade, from its softness. */
export const hueFade = (q: Qualifier) => Math.max(0.5, q.softness * 0.6) // degrees
export const bandFade = (q: Qualifier) => Math.max(0.005, q.softness * 0.004) // of 0 to 1

/** The qualifier as the shaders take it (renderer.wgsl, layer-adjustments.glsl), three vec4s. */
export function qualifierUniforms(q: Qualifier | null | undefined): number[] {
  if (!q) return new Array<number>(12).fill(0)
  return [
    q.hue, q.hueWidth / 2, hueFade(q), bandFade(q),
    q.satMin / 100, q.satMax / 100, q.lumMin / 100, q.lumMax / 100,
    q.hueShift, q.satShift, q.lumShift, 1,
  ]
}

const LUMA = [0.229, 0.6917, 0.0793]
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** A color's hue (degrees), saturation and brightness (0 to 100), measured as the shaders do. */
function measure(linear: readonly number[]) {
  const g = linear.map((v) => Math.max(0, v) ** (1 / 2.2))
  const max = Math.max(...g)
  const chroma = max - Math.min(...g)
  let hue = 0
  if (chroma > 0) {
    const [r, gr, b] = g
    hue = max === r ? (gr - b) / chroma : max === gr ? (b - r) / chroma + 2 : (r - gr) / chroma + 4
  }
  return {
    hue: (hue * 60 + 360) % 360,
    sat: (chroma / Math.max(max, 0.001)) * 100,
    lum: Math.min(1, g[0] * LUMA[0] + g[1] * LUMA[1] + g[2] * LUMA[2]) * 100,
    gray: chroma / Math.max(1, max) < 0.04, // too little color to have a hue
  }
}

/** A qualifier around one color (linear Display P3). What `keep` changes, it changes too. */
export function qualifierAt(linear: readonly number[], keep?: Qualifier | null): Qualifier {
  const c = measure(linear)
  return {
    hue: Math.round(c.hue),
    // The paler a color, the less exact its hue.
    hueWidth: c.gray ? 360 : Math.round(20 + Math.max(0, 20 - c.sat) * 3),
    satMin: c.gray ? 0 : Math.round(clamp(c.sat - 15, 0, 100)),
    satMax: c.gray ? 15 : Math.round(clamp(c.sat + 15, 0, 100)),
    lumMin: Math.round(clamp(c.lum - 20, 0, 100)),
    lumMax: Math.round(clamp(c.lum + 20, 0, 100)),
    softness: keep?.softness ?? 20,
    hueShift: keep?.hueShift ?? 0,
    satShift: keep?.satShift ?? 0,
    lumShift: keep?.lumShift ?? 0,
  }
}

/** The qualifier widened, if it has to be, to take in one more color. */
export function qualifierWith(q: Qualifier, linear: readonly number[]): Qualifier {
  const c = measure(linear)
  let { hue, hueWidth } = q
  if (!c.gray && hueWidth < 360) {
    const from = ((c.hue - hue + 540) % 360) - 180
    const lo = Math.min(-hueWidth / 2, from - 6)
    const hi = Math.max(hueWidth / 2, from + 6)
    hue = Math.round(hue + (lo + hi) / 2 + 360) % 360
    hueWidth = Math.min(360, Math.round(hi - lo))
  }
  const next = {
    ...q, hue, hueWidth,
    satMin: Math.min(q.satMin, Math.round(clamp(c.sat - 5, 0, 100))),
    satMax: Math.max(q.satMax, Math.round(clamp(c.sat + 5, 0, 100))),
    lumMin: Math.min(q.lumMin, Math.round(clamp(c.lum - 5, 0, 100))),
    lumMax: Math.max(q.lumMax, Math.round(clamp(c.lum + 5, 0, 100))),
  }
  return JSON.stringify(next) === JSON.stringify(q) ? q : next
}
