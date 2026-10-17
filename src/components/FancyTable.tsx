import type { Fancy, Selection } from '../types'
export default function FancyTable({ rows, onSelect }: { rows: Fancy[]; onSelect: (s: Selection) => void }) {
  return (
    <section className="market">
      <div className="bar">FANCY BET (mock data)</div>
      <table>
        <thead><tr><th className="minmax">Min =100, Max = 25000</th><th className="l-main hd">NOT</th><th className="b-main hd">YES</th></tr></thead>
        <tbody>
          {rows.map((f) => (
            <tr key={f.name}>
              <td className="runner">{f.name} <button className="book">Book</button></td>
              {f.suspended ? (
                <td colSpan={2} className="susp"><span>SUSPENDED</span> - - -</td>
              ) : (
                <>
                  <td className="odd l-main" onClick={() => f.no.price && onSelect({ market: 'Fancy', runner: f.name + ' NOT', side: 'LAY', price: f.no.price })}><b>{f.no.price}</b><small>{f.no.size}</small></td>
                  <td className="odd b-main" onClick={() => f.yes.price && onSelect({ market: 'Fancy', runner: f.name + ' YES', side: 'BACK', price: f.yes.price })}><b>{f.yes.price}</b><small>{f.yes.size}</small></td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
