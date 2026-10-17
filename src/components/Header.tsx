export default function Header({ balance, liability }: { balance: number; liability: number }) {
  return (
    <header className="header">
      <div className="logo">TestExch</div>
      <div className="hdr-right">
        <span>Liability: <b>{liability.toFixed(2)}</b></span>
        <span>Balance: <b>{balance.toFixed(2)}</b></span>
        <button className="user">demo_user ▾</button>
      </div>
    </header>
  )
}
