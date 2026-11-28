// This is an estimate for animation only; the server decides the round result.
export const CURVE_TIME_MS = 9000
const MAX_FRAME_MS = 40

export function advanceFlightMultiplier(current: number, confirmed: number, frameMs: number): number {
  const delta = Math.min(MAX_FRAME_MS, Math.max(0, frameMs))
  if (current >= 20 || delta === 0) return current
  const naturalGrowth = current * Math.expm1(delta / CURVE_TIME_MS)
  const catchUp = Math.max(0, confirmed - current) * (1 - Math.exp(-delta / 1500))
  return Math.min(20, current + naturalGrowth + catchUp)
}