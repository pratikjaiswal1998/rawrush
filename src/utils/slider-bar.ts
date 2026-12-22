/** Style for a range input: its bar, blue from zero (or its low end) to its value. */
export function sliderBar(value: number, min: number, max: number): React.CSSProperties {
  const at = (v: number) => ((v - min) / (max - min)) * 100
  const zero = at(Math.max(min, Math.min(max, 0)))
  const start = Math.min(zero, at(value))
  const end = Math.max(zero, at(value))
  return sliderBarOf(`var(--slider-track) ${start}%, var(--slider-fill) ${start}% ${end}%, var(--slider-track) ${end}%`)
}

/** The same with any color stops, left to right. */
export function sliderBarOf(stops: string): React.CSSProperties {
  return { '--slider-bar': `linear-gradient(to right, ${stops})` } as React.CSSProperties
}
