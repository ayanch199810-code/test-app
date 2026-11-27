import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Account } from './AccountAccess'

type LedgerEntry = { id: number; amount: number; balanceAfter: number; reason: string; actor: string | null; createdAt: number }
type Props = { onClose: () => void; onAccountUpdated: (user: Account) => void }

const credits = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)

export default function AdminPanel({ onClose, onAccountUpdated }: Props) {
  const [users, setUsers] = useState<Account[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [mode, setMode] = useState<'add' | 'subtract' | 'set'>('add')
  const [amount, setAmount] = useState('100')
  const [reason, setReason] = useState('Admin credit adjustment')
  const [ledger, setLedger] = useState<LedgerEntry[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all')

  const normalizeUser = (value: Account): Account => ({ ...value, isActive: value.isActive === true || (value as unknown as {is_active?: number}).is_active === 1 })
  const selectedUser = users.find((user) => user.id === selectedId) ?? null
  const activeCount = users.filter((user) => user.isActive).length
  const suspendedCount = users.length - activeCount

  const filteredUsers = users.filter((user) => {
    const matchesSearch = user.username.toLowerCase().includes(search.trim().toLowerCase())
    const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? user.isActive : !user.isActive)
    return matchesSearch && matchesStatus
  })



  const loadUsers = useCallback(async () => {
    const response = await fetch('/api/admin/users', { cache: 'no-store' })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || 'Could not load users.')
    setUsers((body.users as Account[]).map(normalizeUser))
    setSelectedId((previous) => previous ?? (body.users[0]?.id ?? null))
  }, [])

  const loadLedger = useCallback(async (userId: number) => {
    const response = await fetch(`/api/admin/users/${userId}/ledger`)
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || 'Could not load credit history.')
    setLedger(body.entries as LedgerEntry[])
  }, [])

  useEffect(() => {
    setSearch('')
    setStatusFilter('all')
    loadUsers().catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Could not load users.'))
  }, [loadUsers])

  useEffect(() => {
    if (selectedId === null) return
    loadLedger(selectedId).catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Could not load credit history.'))
  }, [selectedId, loadLedger])

  const applyCredits = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedUser) return
    setBusy(true)
    setError('')
    setNotice('')
    const signedAmount = mode === 'subtract' ? -Math.abs(Number(amount)) : Number(amount)
    try {
      const response = await fetch(`/api/admin/users/${selectedUser.id}/credits`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: mode === 'set' ? 'set' : 'adjust', amount: signedAmount, reason }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not update credits.')
      setUsers((previous) => previous.map((user) => user.id === body.user.id ? normalizeUser(body.user as Account) : user))
      onAccountUpdated(body.user as Account)
      setNotice(`Credits updated for ${body.user.username}.`)
      await loadLedger(selectedUser.id)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not update credits.')
    } finally {
      setBusy(false)
    }
  }

  const createUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: newUsername, password: newPassword }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not create account.')
      setUsers((previous) => [normalizeUser(body.user as Account), ...previous])
      setSelectedId(body.user.id)
      setNewUsername('')
      setNewPassword('')
      setNotice(`Created account ${body.user.username} with 1,000 starting credits.`)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not create account.')
    } finally {
      setBusy(false)
    }
  }

  const toggleUser = async (user: Account) => {
    setError('')
    setNotice('')
    try {
      const response = await fetch(`/api/admin/users/${user.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !user.isActive }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not update account status.')
      const updatedUser = normalizeUser(body.user as Account)
      setUsers((previous) => previous.map((entry) => entry.id === user.id ? updatedUser : entry))
      setNotice(`${updatedUser.username} ${updatedUser.isActive ? 'reactivated' : 'suspended'}.`)
      await loadUsers()
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not update account status.')
    }
  }

  return (
    <div className="admin-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="admin-panel" role="dialog" aria-modal="true" aria-labelledby="admin-title">
        <header className="admin-header">
          <div><span className="section-kicker">ARCADE OPERATIONS</span><h2 id="admin-title">Admin dashboard</h2></div>
          <button type="button" className="admin-close" onClick={onClose} aria-label="Close admin dashboard">×</button>
        </header>
        <p className="admin-disclaimer">Manage accounts and virtual credits. Every credit change is recorded in the ledger.</p>
        {error && <div className="account-error" role="alert">{error}</div>}
        {notice && <div className="admin-notice" role="status">{notice}</div>}
        <div className="admin-tools"><div className="admin-search"><span>⌕</span><input aria-label="Search users" placeholder="Search username" value={search} onChange={(event) => setSearch(event.target.value)} /></div><div className="admin-status-filter"><button type="button" aria-pressed={statusFilter === 'all'} className={statusFilter === 'all' ? 'filter-active' : ''} onClick={() => setStatusFilter('all')}>All</button><button type="button" aria-pressed={statusFilter === 'active'} className={statusFilter === 'active' ? 'filter-active' : ''} onClick={() => setStatusFilter('active')}>Active</button><button type="button" aria-pressed={statusFilter === 'suspended'} className={statusFilter === 'suspended' ? 'filter-active' : ''} onClick={() => setStatusFilter('suspended')}>Suspended</button></div></div>
        <form className="admin-create-user" onSubmit={createUser}><div><span className="section-kicker">QUICK USER CREATE</span><h3>Create account</h3></div><input aria-label="New username" minLength={3} maxLength={24} required placeholder="Username" value={newUsername} onChange={(event) => setNewUsername(event.target.value)} /><input aria-label="New password" type="password" minLength={12} maxLength={128} required placeholder="Password (12+ characters)" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /><button type="submit" disabled={busy}>{busy ? 'WORKING…' : 'CREATE & ADD 1,000 CR'}</button></form>

        <div className="admin-user-list">
          <div className="admin-list-heading"><b>ACCOUNTS</b><span>{activeCount} ACTIVE · {suspendedCount} SUSPENDED · {filteredUsers.length} SHOWN</span><button type="button" className="admin-refresh" onClick={() => void loadUsers().catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : 'Could not load users.'))}>Refresh</button></div>
          {filteredUsers.map((user) => <div className={`admin-user-row ${user.id === selectedId ? 'admin-user-selected' : ''}`} key={user.id}>
            <button type="button" className="admin-user-select" onClick={() => { setSelectedId(user.id); setError(''); setNotice('') }}>
              <span className="admin-avatar">{user.username.slice(0, 1).toUpperCase()}</span>
              <span className="admin-username"><b>{user.username}</b><small>{user.role} · {user.isActive ? 'active' : 'suspended'}</small></span>
              <strong>{credits(user.credits)} <small>CR</small></strong>
            </button>
            {user.role !== 'admin' && <button type="button" className={`admin-status-button ${user.isActive ? '' : 'is-suspended'}`} onClick={() => toggleUser(user)}>{user.isActive ? 'SUSPEND' : 'REACTIVATE'}</button>}
          </div>)}
          {filteredUsers.length === 0 && <div className="admin-empty">No matching accounts found.</div>}
        </div>

        {selectedUser && <div className="admin-lower-grid">
          <form className="admin-adjust-form" onSubmit={applyCredits}>
            <span className="section-kicker">CREDIT CONTROLS</span>
            <h3>{selectedUser.username}<span> · {credits(selectedUser.credits)} credits</span></h3>
            <label htmlFor="credit-mode">Action</label>
            <select id="credit-mode" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
              <option value="add">Add credits</option><option value="subtract">Subtract credits</option><option value="set">Set balance</option>
            </select>
            <label htmlFor="credit-amount">{mode === 'set' ? 'New balance' : 'Amount'} <span>up to 2 decimals</span></label>
            <input id="credit-amount" type="number" min="0" max="10000000" step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} />
            <label htmlFor="credit-reason">Audit note</label>
            <input id="credit-reason" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
            <button className="action-button bet-button admin-submit" type="submit" disabled={busy}>{busy ? 'SAVING…' : 'SAVE CREDIT CHANGE'}</button>
          </form>
          <div className="admin-ledger">
            <span className="section-kicker">AUDIT TRAIL</span><h3>Recent credit activity</h3>
            <div className="ledger-list">
              {ledger.map((entry) => <div className="ledger-row" key={entry.id}>
                <div><b>{entry.reason}</b><small>{new Date(entry.createdAt).toLocaleString()} · {entry.actor ? `by ${entry.actor}` : 'system'}</small></div>
                <span className={entry.amount >= 0 ? 'ledger-positive' : 'ledger-negative'}>{entry.amount > 0 ? '+' : ''}{credits(entry.amount)}<small> → {credits(entry.balanceAfter)}</small></span>
              </div>)}
              {ledger.length === 0 && <div className="admin-empty">No credit activity.</div>}
            </div>
          </div>
        </div>}
      </section>
    </div>
  )
}
