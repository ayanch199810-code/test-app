export type Side = 'BACK' | 'LAY'
export interface Cell { price: number | null; size: number | null }
export interface Runner { name: string; pl: number; back: Cell[]; lay: Cell[] }
export interface Selection { market: 'Match Odds' | 'Bookmaker' | 'Fancy'; runner: string; side: Side; price: number }
export interface Bet { id: number; market: string; runner: string; side: Side; price: number; stake: number; date: string }
export interface Fancy { name: string; no: Cell; yes: Cell; suspended: boolean }
export interface OddsResponse { fixtureId: string | number; team1: string; team2: string; startTime: string | null; prices: number[] }
