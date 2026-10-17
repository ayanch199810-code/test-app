import type { Bet } from '../types'

function Table({ title, cols, rows }: { title: string; cols: string[]; rows: (string | number)[][] }) {
  return (
    <section className="side">
      <div className="bar">{title}</div>
      <table className="small">
        <thead><tr>{cols.map((c) => <th key={c} className="ph">{c}</th>)}</tr></thead>
        <tbody>
          {rows.length ? rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v}</td>)}</tr>) : <tr><td colSpan={cols.length} className="empty">No bets</td></tr>}
        </tbody>
      </table>
    </section>
  )
}

export default function BetTables({ bets }: { bets: Bet[] }) {
  const matched = bets.filter((b) => b.market !== 'Fancy')
  const session = bets.filter((b) => b.market === 'Fancy')
  return (
    <>
      <Table title="Matched Bets" cols={['Sr.', 'Odds', 'Stake', 'BetType', 'Team', 'Date', 'MatchType']}
        rows={matched.map((b, i) => [i + 1, b.price, b.stake, b.side, b.runner, b.date, b.market])} />
      <Table title="Session Bets" cols={['Sr.', 'Session', 'Run(Line)', 'Stake', 'Type', 'Date']}
        rows={session.map((b, i) => [i + 1, b.runner, b.price, b.stake, b.side, b.date])} />
      <Table title="Toss Bet" cols={['Sr.', 'Odds', 'Stake', 'Team', 'Date']} rows={[]} />
    </>
  )
}
