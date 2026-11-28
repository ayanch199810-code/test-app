// Leave a small buffer behind the last server-confirmed value to absorb poll jitter.
const DISPLAY_BUFFER_MS = 250
const CURVE_TIME_MS = 8500
const MAX_FRAME_MS = 40

export function advanceFlightMultiplier(current: number, confirmed: number, frameMs: number): number {
  const delta = Math.min(MAX_FRAME_MS, Math.max(0, frameMs))
  const ceiling = Math.max(1, confirmed * Math.exp(-DISPLAY_BUFFER_MS / CURVE_TIME_MS))
  if (current >= ceiling || delta === 0) return current

  const naturalGrowth = current * Math.expm1(delta / CURVE_TIME_MS)
  const catchUp = (ceiling - current) * (1 - Math.exp(-delta / 1200))
  return Math.min(ceiling, current + naturalGrowth + catchUp)
}