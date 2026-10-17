// MOCK DATA: clearly fake, used where OddsPapi has no Bookmaker/Fancy market
// or when the API is unavailable. Demo only.
import type { Fancy, Runner } from '../types'

const cell = (price: number, size: number) => ({ price, size })

export const MOCK_TEAMS = ['Team A', 'Team B'] as const

export function ladder(team: string, price: number, offset = 0): Runner {
  const r = (n: number) => Math.round(n * 100) / 100
  return {
    name: team,
    pl: 0,
    back: [cell(r(price - 0.02), 1200), cell(r(price - 0.01), 3400), cell(r(price), 5200)],
    lay: [cell(r(price + 0.02 + offset), 4800), cell(r(price + 0.03 + offset), 2100), cell(r(price + 0.04 + offset), 900)],
  }
}

export const MOCK_BOOKMAKER = (t1: string, t2: string): Runner[] => [
  { name: t1, pl: 0, back: [cell(1.9, 100000)], lay: [cell(1.95, 100000)] },
  { name: t2, pl: 0, back: [cell(2.05, 100000)], lay: [cell(2.1, 100000)] },
]

export const MOCK_FANCY: Fancy[] = [
  { name: '6 over run QB', no: { price: 48, size: 100 }, yes: { price: 49, size: 100 }, suspended: false },
  { name: '10 over run QB', no: { price: 82, size: 100 }, yes: { price: 83, size: 100 }, suspended: false },
  { name: '20 over run QB', no: { price: null, size: null }, yes: { price: null, size: null }, suspended: true },
  { name: '30 over run QB', no: { price: null, size: null }, yes: { price: null, size: null }, suspended: true },
  { name: 'Fall of 1st wkt QB', no: { price: 24, size: 100 }, yes: { price: 25, size: 100 }, suspended: false },
]
