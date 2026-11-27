import { useState, type FormEvent } from 'react'

export type Account = {
  id: number
  username: string
  role: 'user' | 'admin'
  credits: number
  isActive: boolean
  createdAt: number
}

type Props = { onAuthenticated: (user: Account) => void; notice?: string }

export default function AccountAccess({ onAuthenticated, notice }: Props) {

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not complete sign in.')
      setPassword('')
      onAuthenticated(body.user as Account)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not connect to the server.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="account-page">
      <section className="account-card">
        <a className="aviator-brand account-brand" href="#game"><span className="brand-mark">✦</span> SKY<span>HIGH</span></a>
        <div className="account-eyebrow">PLAY-CREDIT ARCADE</div>
        <h1>Welcome back</h1>
        <p className="account-intro">Sign in to keep your demo credits and game history saved on this device.</p>
        {notice && <div className="admin-notice" role="status">{notice}</div>}
        <form className="account-form" onSubmit={submit}>
          <label htmlFor="account-username">Username</label>
          <input id="account-username" name="username" autoComplete="username" minLength={3} maxLength={24} required value={username} onChange={(event) => setUsername(event.target.value)} placeholder="3–24 letters or numbers" />
          <label htmlFor="account-password">Password</label>
          <input id="account-password" name="password" type="password" autoComplete="current-password" minLength={6} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Your password" />
          {error && <div className="account-error" role="alert">{error}</div>}
          <button className="action-button bet-button account-submit" type="submit" disabled={busy}>{busy ? 'PLEASE WAIT…' : 'SIGN IN'} <span>↗</span></button>
        </form>
        <div className="account-demo-note"><b>PLAY ONLY</b><span>Credits are virtual, have no cash value, and cannot be purchased or withdrawn.</span></div>
      </section>
    </main>
  )
}
