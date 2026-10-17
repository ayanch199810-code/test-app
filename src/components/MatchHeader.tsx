import { useEffect, useState } from 'react'

function countdown(start: Date | null, now: number) {
  if (!start) return '--'
  const s = Math.max(0, Math.floor((start.getTime() - now) / 1000))
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`
}

export default function MatchHeader({ t1, t2, start, open, onToggle }: { t1: string; t2: string; start: string | null; open: boolean; onToggle: () => void }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i) }, [])
  const d = start ? new Date(start) : null
  return (
    <div className="bar match-header">
      <span className="dot" />
      <b>{t1} v {t2}</b>
      <span className="date">{d ? d.toLocaleString() : 'Date TBC'}</span>
      <span className="pill">{countdown(d, now)}</span>
      <button className="chev" onClick={onToggle} aria-label="toggle">{open ? '▲' : '▼'}</button>
    </div>
  )
}
