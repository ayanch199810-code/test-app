// Tiny proxy: injects ODDSPAPI_API_KEY server-side so it never reaches the browser.
import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync, existsSync } from 'node:fs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
if (existsSync(path.join(root, '.env'))) {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/)
    if (m && !line.trim().startsWith('#') && !(m[1] in process.env)) process.env[m[1]] = m[2]
  }
}

const {
  adjustUserCredits,
  authenticate,
  bootstrapAdmin,
  cashOutGameRound,
  changeAdminManagedPassword,
  createSession,
  createUser,
  deleteSession,
  getActiveGameRound,
  getAuditMetrics,
  getGameHistory,
  getGameRound,
  getSessionInfo,
  getUserLedger,
  listUsers,
  refillUserCredits,
  recordSessionActivity,
  setUserActive,
  startGameRound,
} = await import('./turso-store.js')

const BASE = process.env.ODDSPAPI_BASE_URL || 'https://api.oddspapi.io/v4'
const PORT = Number(process.env.PORT || 3000)
const app = express()
const SESSION_COOKIE = 'aviator_session'
const SESSION_MAX_AGE = 30 * 24 * 60 * 60
const authAttempts = new Map()
const mutationMethods = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

if (Boolean(process.env.ADMIN_USERNAME) !== Boolean(process.env.ADMIN_PASSWORD)) {
  throw new Error('Set both ADMIN_USERNAME and ADMIN_PASSWORD to bootstrap the administrator account')
}
if (process.env.ADMIN_USERNAME) await bootstrapAdmin(process.env.ADMIN_USERNAME, process.env.ADMIN_PASSWORD)

app.disable('x-powered-by')
app.use(express.json({ limit: '10kb' }))

function cookieToken(req) {
  const cookies = req.headers.cookie?.split(';') ?? []
  const entry = cookies.find((cookie) => cookie.trim().startsWith(`${SESSION_COOKIE}=`))
  if (!entry) return null
  try { return decodeURIComponent(entry.trim().slice(SESSION_COOKIE.length + 1)) } catch { return null }
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE}${secure}`)
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`)
}

function sameOrigin(req, res, next) {
  const origin = req.get('origin')
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Request origin not allowed' })
    } catch {
      return res.status(403).json({ error: 'Request origin not allowed' })
    }
  }
  next()
}

function limitAttempts(req, res, next) {
  const key = `${req.ip}:${req.path.startsWith('/api/admin/') && req.path.endsWith('/password') ? '/api/admin/password' : req.path}`
  const timestamp = Date.now()
  const current = authAttempts.get(key)
  if (!current || timestamp - current.startedAt > 15 * 60 * 1000) {
    authAttempts.set(key, { startedAt: timestamp, count: 1 })
    return next()
  }
  if (current.count >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' })
  current.count += 1
  next()
}

function requireAuth(req, res, next) {
  const token = cookieToken(req)
  Promise.resolve(getSessionInfo(token)).then((session) => {
    if (!session) return res.status(401).json({ error: 'Sign in required' })
    req.user = session.user
    req.idleExpiresAt = session.idleExpiresAt
    req.sessionToken = token
    next()
  }).catch((error) => {
    console.error('Session lookup failed:', error.message)
    res.status(500).json({ error: 'Could not verify session.' })
  })
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' })
  next()
}

app.use('/api', (req, res, next) => mutationMethods.has(req.method) ? sameOrigin(req, res, next) : next())
app.use('/api/game', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })

app.post('/api/auth/login', limitAttempts, async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : ''
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  if (!username || !password || password.length > 128) return res.status(400).json({ error: 'Enter your username and password.' })
  try {
    const user = await authenticate(username, password)
    if (!user) return res.status(401).json({ error: 'Incorrect username or password, or this account is disabled.' })
    const session = await createSession(user.id)
    setSessionCookie(res, session.token)
    res.json({ user })
  } catch (error) {
    console.error('Login failed:', error.message)
    res.status(500).json({ error: 'Could not sign in.' })
  }
})

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  await deleteSession(req.sessionToken)
  clearSessionCookie(res)
  res.json({ ok: true })
})

app.get('/api/auth/me', requireAuth, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ user: req.user, idleRemainingMs: Math.max(0, req.idleExpiresAt - Date.now()) }) })

app.post('/api/auth/activity', requireAuth, async (req, res) => {
  const session = await recordSessionActivity(req.sessionToken)
  if (!session) return res.status(401).json({ error: 'Sign in required' })
  res.setHeader('Cache-Control', 'no-store')
  res.json({ idleRemainingMs: Math.max(0, session.idleExpiresAt - Date.now()) })
})

app.patch('/api/admin/password', requireAuth, requireAdmin, limitAttempts, async (req, res) => {
  const result = await changeAdminManagedPassword(req.user.id, req.user.id, req.body?.currentPassword, req.body?.newPassword, req.sessionToken)
  if (result.error === 'invalid_password') return res.status(400).json({ error: 'Enter your current password and a new password of 12–128 characters.' })
  if (result.error === 'incorrect_password') return res.status(403).json({ error: 'Current password is incorrect.' })
  if (result.error) return res.status(401).json({ error: 'Please sign in again.' })
  clearSessionCookie(res)
  res.json({ ok: true })
})

app.patch('/api/admin/users/:id/password', requireAuth, requireAdmin, limitAttempts, async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || id < 1 || id === req.user.id) return res.status(400).json({ error: 'Select a user account to reset.' })
  const result = await changeAdminManagedPassword(req.user.id, id, undefined, req.body?.newPassword, req.sessionToken)
  if (result.error === 'invalid_password') return res.status(400).json({ error: 'Enter a new password of 6–128 characters.' })
  if (result.error === 'forbidden') return res.status(403).json({ error: 'Admin accounts must change their own passwords.' })
  if (result.error === 'not_found') return res.status(404).json({ error: 'User not found.' })
  if (result.error) return res.status(401).json({ error: 'Please sign in again.' })
  res.json({ ok: true })
})

app.post('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : ''
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  if (!/^[a-zA-Z0-9_.-]{3,24}$/.test(username)) return res.status(400).json({ error: 'Username must be 3–24 letters, numbers, dots, dashes, or underscores.' })
  if (password.length < 6 || password.length > 128) return res.status(400).json({ error: 'Password must be 6–128 characters.' })
  const startingCredits = Number(req.body?.startingCredits)
  if (!Number.isFinite(startingCredits) || startingCredits < 0 || startingCredits > 10000000) return res.status(400).json({ error: 'Starting credits must be between 0 and 10,000,000.' })
  try {
    const user = await createUser(username, password, 'user', startingCredits)
    res.status(201).json({ user })
  } catch (error) {
    if (String(error.message).includes('UNIQUE constraint failed')) return res.status(409).json({ error: 'That username is already taken.' })
    res.status(500).json({ error: 'Could not create account.' })
  }
})

app.get('/api/admin/audit', requireAuth, requireAdmin, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json(await getAuditMetrics())
})

app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  const allUsers = await listUsers()
  const query = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : ''
  const status = typeof req.query.status === 'string' ? req.query.status : 'all'
  const users = allUsers.filter((user) => {
    const statusMatches = status === 'all' || (status === 'active' ? user.isActive : status === 'suspended' ? !user.isActive : true)
    const searchMatches = !query || user.username.toLowerCase().includes(query)
    return statusMatches && searchMatches
  })
  res.json({ users, activeCount: allUsers.filter((user) => user.isActive).length, suspendedCount: allUsers.filter((user) => !user.isActive).length })
})

app.get('/api/account/ledger', requireAuth, async (req, res) => {
  res.json({ entries: await getUserLedger(req.user.id) })
})

app.get('/api/admin/users/:id/ledger', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid user id.' })
  res.json({ entries: await getUserLedger(id) })
})
app.patch('/api/admin/users/:id/credits', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id)
  const amount = req.body?.amount
  const mode = req.body?.mode
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid user id.' })
  const result = await adjustUserCredits(id, req.user.id, mode, amount, reason)
  if (result.error === 'not_found') return res.status(404).json({ error: 'User not found.' })
  if (result.error === 'invalid_amount') return res.status(400).json({ error: 'Enter a valid credit amount.' })
  if (result.error === 'invalid_reason') return res.status(400).json({ error: 'Reason must be 200 characters or fewer.' })
  if (result.error === 'out_of_range') return res.status(400).json({ error: 'Resulting balance must be between 0 and 10,000,000 credits.' })
  res.json(result)
})
app.patch('/api/admin/users/:id/status', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isSafeInteger(id) || id < 1 || typeof req.body?.isActive !== 'boolean') return res.status(400).json({ error: 'Invalid account status request.' })
  const result = await setUserActive(id, req.user.id, req.body.isActive)
  if (!result) return res.status(404).json({ error: 'User not found.' })
  if (result.error) return res.status(400).json({ error: 'The administrator account cannot be disabled.' })
  res.json(result)
})

app.post('/api/credits/refill', requireAuth, async (req, res) => {
  const result = await refillUserCredits(req.user.id)
  if (!result) return res.status(404).json({ error: 'Account not found.' })
  if (result.error === 'round_active') return res.status(409).json({ error: 'Finish the current flight before refilling credits.' })
  res.json(result)
})

app.get('/api/game/active', requireAuth, async (req, res) => res.json({ round: await getActiveGameRound(req.user.id) }))
app.get('/api/game/history', requireAuth, async (req, res) => res.json({ rounds: await getGameHistory(req.user.id) }))
app.post('/api/game/start', requireAuth, async (req, res) => {
  const result = await startGameRound(req.user.id, req.body?.stake)
  if (result.error === 'invalid_stake') return res.status(400).json({ error: 'Stake must be a positive amount up to two decimal places.' })
  if (result.error === 'minimum_stake') return res.status(400).json({ error: 'The minimum stake is 100 play credits.' })
  if (result.error === 'insufficient_credits') return res.status(409).json({ error: 'Not enough play credits.' })
  if (result.error === 'round_active') return res.status(409).json({ error: 'A flight is already in progress.' })
  if (result.error) return res.status(404).json({ error: 'Account not found.' })
  res.status(201).json(result)
})
app.get('/api/game/:id', requireAuth, async (req, res) => {
  const round = await getGameRound(req.user.id, req.params.id)
  if (!round) return res.status(404).json({ error: 'Flight not found.' })
  res.json({ round })
})
app.post('/api/game/:id/cashout', requireAuth, async (req, res) => {
  const result = await cashOutGameRound(req.user.id, req.params.id, req.body?.multiplier)
  if (result.error === 'not_found') return res.status(404).json({ error: 'Flight not found.' })
  if (result.error === 'crashed' || result.error === 'round_ended') return res.status(409).json({ error: 'This flight has ended.', ...result })
  res.json(result)
})

app.use((err, req, res, _next) => {
  console.error('Unexpected error:', err)
  res.status(500).json({ error: 'Internal server error' })
})

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(root, 'dist')))
  app.use((_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')))
} else if (!process.env.VERCEL) {
  const { createServer } = await import('vite')
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' })
  app.use(vite.middlewares)
}

export { app }
export default app

if (!process.env.VERCEL) {
  app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}/`))
}
