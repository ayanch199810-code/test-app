export default function Scoreboard({ t1, t2 }: { t1: string; t2: string }) {
  return (
    <div className="score">
      <div className="score-num">0 - 0</div>
      <div className="score-teams"><span>{t1.toUpperCase()}</span><span>{t2.toUpperCase()}</span></div>
    </div>
  )
}
