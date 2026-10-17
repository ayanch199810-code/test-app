import { useCallback, useEffect, useState } from 'react'
import Header from './components/Header'
import NavBar from './components/NavBar'
import NewsTicker from './components/NewsTicker'
import MatchHeader from './components/MatchHeader'
import Scoreboard from './components/Scoreboard'
import MatchOddsTable from './components/MatchOddsTable'
import BookmakerTable from './components/BookmakerTable'
import FancyTable from './components/FancyTable'
import BetSlip from './components/BetSlip'
import BetTables from './components/BetTables'
import { ladder, MOCK_BOOKMAKER, MOCK_FANCY, MOCK_TEAMS } from './mock'
import type { Bet, OddsResponse, Selection } from './types'
import './App.css'

const POLL_MS = 8000

export default function App() {
  const [data, setData] = useState<OddsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(true)
  const [balance, setBalance] = useState(100000)
  const [bets, setBets] = useState<Bet[]>([])
  const [sel, setSel] = useState<Selection | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/odds')
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      setData(j)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load odds')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line
    load()
    const i = setInterval(load, POLL_MS)
    return () => clearInterval(i)
  }, [load])

  const t1 = data?.team1 ?? MOCK_TEAMS[0]
  const t2 = data?.team2 ?? MOCK_TEAMS[1]
  const [p1, p2] = data?.prices ?? [1.9, 2.1]
  const runners = [ladder(t1, p1), ladder(t2, p2)]

  const place = (stake: number) => {
    if (!sel || stake > balance) return
    setBalance((b) => b - stake)
    setBets((b) => [...b, { id: Date.now(), market: sel.market, runner: sel.runner, side: sel.side, price: sel.price, stake, date: new Date().toLocaleString() }])
    setSel(null)
  }

  return (
    <>
      <Header balance={balance} liability={bets.reduce((s, b) => s + b.stake, 0)} />
      <NavBar />
      <NewsTicker />
      <main className="layout">
        <div className="main-col">
          {loading && <div className="status">Loading odds…</div>}
          {error && <div className="status err">OddsPapi unavailable ({error}). Showing mock data.</div>}
          <MatchHeader t1={t1} t2={t2} start={data?.startTime ?? null} open={open} onToggle={() => setOpen(!open)} />
          {open && (
            <>
              <Scoreboard t1={t1} t2={t2} />
              <MatchOddsTable runners={runners} onSelect={setSel} />
              <BookmakerTable runners={MOCK_BOOKMAKER(t1, t2)} onSelect={setSel} />
              <FancyTable rows={MOCK_FANCY} onSelect={setSel} />
            </>
          )}
        </div>
        <aside className="side-col">
          <BetSlip key={sel ? `${sel.market}${sel.runner}${sel.side}` : 'none'} selection={sel} balance={balance} onPlace={place} onCancel={() => setSel(null)} />
          <BetTables bets={bets} />
        </aside>
      </main>
    </>
  )
}
