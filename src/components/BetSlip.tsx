import { useState } from 'react'
import type { Selection } from '../types'

interface Props { selection: Selection | null; balance: number; onPlace: (stake: number) => void; onCancel: () => void }

export default function BetSlip({ selection, balance, onPlace, onCancel }: Props) {
  const [stake, setStake] = useState('')
  const n = Number(stake)
  const err = n > balance ? 'Insufficient demo balance' : ''
  return (
    <section className="side">
      <div className="bar">BetSlip</div>
      {!selection ? <p className="empty">Click on odds to add a selection.</p> : (
        <div className="slip">
          <div className={`slip-head ${selection.side === 'BACK' ? 'b-main' : 'l-main'}`}>{selection.side} {selection.runner} @ {selection.price}</div>
          <input type="number" min="1" placeholder="Stake" value={stake} onChange={(e) => setStake(e.target.value)} />
          {err && <div className="neg">{err}</div>}
          <div className="slip-btns">
            <button onClick={onCancel}>Cancel</button>
            <button disabled={!(n > 0) || !!err} onClick={() => { onPlace(n); setStake('') }}>Place Bet (simulated)</button>
          </div>
        </div>
      )}
    </section>
  )
}
