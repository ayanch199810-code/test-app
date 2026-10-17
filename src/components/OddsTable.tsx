import type { Runner, Selection } from '../types'

interface Props { title: string; minMax: string; runners: Runner[]; market: Selection['market']; onSelect: (s: Selection) => void }

export default function OddsTable({ title, minMax, runners, market, onSelect }: Props) {
  const n = runners[0]?.back.length ?? 1
  const shades = n === 3 ? ['b-light', 'b-mid', 'b-main'] : ['b-main']
  const lshades = n === 3 ? ['l-main', 'l-mid', 'l-light'] : ['l-main']
  const cell = (r: Runner, side: 'BACK' | 'LAY', i: number, cls: string) => {
    const c = (side === 'BACK' ? r.back : r.lay)[i]
    return (
      <td key={side + i} className={`odd ${cls}`} onClick={() => c.price && onSelect({ market, runner: r.name, side, price: c.price })}>
        <b>{c.price ?? '-'}</b><small>{c.size ?? ''}</small>
      </td>
    )
  }
  return (
    <section className="market">
      <div className="bar">{title}</div>
      <table>
        <thead>
          <tr><th className="minmax">{minMax}</th><th colSpan={n} className="b-main hd">BACK</th><th colSpan={n} className="l-main hd">LAY</th></tr>
        </thead>
        <tbody>
          {runners.map((r) => (
            <tr key={r.name}>
              <td className="runner">{r.name}<div className={r.pl < 0 ? 'neg' : 'pos'}>{r.pl}</div></td>
              {shades.map((c, i) => cell(r, 'BACK', i, c))}
              {lshades.map((c, i) => cell(r, 'LAY', i, c))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
