const items = [['▶', 'In Play'], ['🏏', 'Cricket'], ['⚽', 'Soccer'], ['🎾', 'Tennis'], ['🃏', 'Teen Patti'], ['📺', 'Live TV']]
export default function NavBar() {
  return (
    <nav className="nav">
      {items.map(([i, n]) => <a key={n} href="#" onClick={(e) => e.preventDefault()}><span>{i}</span> {n}</a>)}
    </nav>
  )
}
