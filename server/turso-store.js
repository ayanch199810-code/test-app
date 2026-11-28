import { createHash, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'

const scrypt = promisify(scryptCallback)
const SESSION_DAYS = 30
const SESSION_IDLE_MS = 300_000
const FLIGHT_CURVE_TIME_MS = 9000
const STARTING_CREDITS_CENTS = 100_000
const MAX_CREDITS_CENTS = 1_000_000_000

if (!process.env.TURSO_DATABASE_URL && process.env.VERCEL) {
  throw new Error('TURSO_DATABASE_URL is required when deployed on Vercel')
}

const client = createClient(process.env.TURSO_DATABASE_URL
  ? { url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN }
  : { url: 'file:data/aviator-turso.sqlite' })

await client.executeMultiple(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  credits_cents INTEGER NOT NULL DEFAULT 100000,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER
);
CREATE TABLE IF NOT EXISTS credit_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  actor_user_id INTEGER,
  amount_cents INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS game_rounds (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  stake_cents INTEGER NOT NULL,
  crash_point REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'flying',
  cashed_out_at REAL,
  payout_cents INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS security_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  actor_user_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS ledger_user_id_idx ON credit_ledger(user_id);
CREATE INDEX IF NOT EXISTS round_user_idx ON game_rounds(user_id, created_at);
`)

const ensureLedgerRoundNumber = await client.execute("PRAGMA table_info(credit_ledger)")
if (!ensureLedgerRoundNumber.rows.some((column) => column.name === 'round_number')) await client.execute('ALTER TABLE credit_ledger ADD COLUMN round_number INTEGER')
const ensureRoundNumber = await client.execute("PRAGMA table_info(game_rounds)")
if (!ensureRoundNumber.rows.some((column) => column.name === 'round_number')) await client.execute('ALTER TABLE game_rounds ADD COLUMN round_number INTEGER')
const sessionColumns = await client.execute('PRAGMA table_info(sessions)')
if (!sessionColumns.rows.some((column) => column.name === 'last_activity_at')) {
  try { await client.execute('ALTER TABLE sessions ADD COLUMN last_activity_at INTEGER') }
  catch (error) { if (!String(error.message).includes('duplicate column name')) throw error }
}
// Existing sessions receive one five-minute grace period when the feature is deployed.
await client.execute({ sql: 'UPDATE sessions SET last_activity_at=? WHERE last_activity_at IS NULL', args: [Date.now()] })


const now = () => Date.now()

// Assign sequential round numbers to existing and future rounds, and link old ledger entries to their round.
const roundRows = await client.execute('SELECT id, user_id, created_at, round_number FROM game_rounds ORDER BY user_id, created_at ASC, id ASC')
const roundCounters = new Map()
for (const row of roundRows.rows) {
  const userId = Number(row.user_id)
  let roundNumber = Number(row.round_number)
  if (!Number.isInteger(roundNumber) || roundNumber < 1) {
    roundNumber = (roundCounters.get(userId) || 0) + 1
    roundCounters.set(userId, roundNumber)
    await client.execute({ sql: 'UPDATE game_rounds SET round_number=? WHERE id=?', args: [roundNumber, String(row.id)] })
  } else {
    roundCounters.set(userId, Math.max(roundCounters.get(userId) || 0, roundNumber))
  }
}

const ledgerRows = await client.execute('SELECT id, reason, round_number FROM credit_ledger WHERE round_number IS NULL')
for (const row of ledgerRows.rows) {
  const reason = String(row.reason)
  const roundMatch = reason.match(/(?:stake|payout) · ([0-9a-f]{32})/i)
  if (!roundMatch) continue
  const gameRound = await client.execute({ sql: 'SELECT round_number FROM game_rounds WHERE id=?', args: [roundMatch[1]] })
  const roundNumber = gameRound.rows[0]?.round_number
  if (Number.isInteger(Number(roundNumber))) {
    await client.execute({ sql: 'UPDATE credit_ledger SET round_number=? WHERE id=?', args: [Number(roundNumber), Number(row.id)] })
  }
}


function publicUser(row) {
  if (!row) return null
  return { id: Number(row.id), username: row.username, role: row.role,
    credits: Number(row.credits_cents) / 100, isActive: Number(row.is_active) === 1, createdAt: Number(row.created_at) }
}

async function passwordHash(password) {
  const salt = randomBytes(16)
  const result = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  return `scrypt$16384$8$1$${salt.toString('hex')}$${result.toString('hex')}`
}

async function verifyPassword(password, encoded) {
  try {
    const [scheme, n, r, p, saltHex, hashHex] = encoded.split('$')
    if (scheme !== 'scrypt' || n !== '16384' || r !== '8' || p !== '1') return false
    const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
    return timingSafeEqual(Buffer.from(hashHex, 'hex'), actual)
  } catch { return false }
}

function digest(token) { return createHash('sha256').update(token).digest('hex') }
function cents(value) { const number = Number(value); if (!Number.isFinite(number) || Math.abs(number) * 100 > MAX_CREDITS_CENTS) return null; return Math.round(number * 100) }

async function getUserById(id) {
  const result = await client.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [id] })
  return publicUser(result.rows[0])
}

async function audit(userId, actorId, amountCents, balanceCents, reason, createdAt = now()) {
  await client.execute({ sql: 'INSERT INTO credit_ledger (user_id, actor_user_id, amount_cents, balance_after_cents, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)', args: [userId, actorId, amountCents, balanceCents, reason, createdAt] })
}

export async function createUser(username, password, role = 'user', startingCredits = 1000) {
  const createdAt = now()
  const encoded = await passwordHash(password)
  const transaction = await client.transaction('write')
  try {
    const inserted = await transaction.execute({ sql: 'INSERT INTO users (username, password_hash, role, credits_cents, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)', args: [username, encoded, role, Math.round(Number(startingCredits) * 100), createdAt] })
    const id = Number(inserted.lastInsertRowid)
    await transaction.execute({ sql: 'INSERT INTO credit_ledger (user_id, actor_user_id, amount_cents, balance_after_cents, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)', args: [id, id, Math.round(Number(startingCredits) * 100), Math.round(Number(startingCredits) * 100), 'Welcome play credits', createdAt] })
    await transaction.commit()
    return getUserById(id)
  } catch (error) { await transaction.rollback(); throw error }
}

export async function bootstrapAdmin(username, password) {
  if (!username || !password) return
  const existing = await client.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1")
  if (existing.rows.length) return
  if (!/^[a-zA-Z0-9_.-]{3,24}$/.test(username) || password.length < 12 || password.length > 128) {
    throw new Error('ADMIN_USERNAME must be 3-24 letters/numbers/._- and ADMIN_PASSWORD must be 12-128 characters')
  }
  return createUser(username, password, 'admin')
}

export async function authenticate(username, password) {
  const result = await client.execute({ sql: 'SELECT * FROM users WHERE username = ? COLLATE NOCASE LIMIT 1', args: [username] })
  const row = result.rows[0]
  if (!row) return null
  const valid = await verifyPassword(password, String(row.password_hash))
  return valid && row.is_active ? publicUser(row) : null
}

export async function changeAdminManagedPassword(actorId, targetId, currentPassword, newPassword, sessionToken) {
  const isSelf = actorId === targetId
  if ((isSelf && (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 128)) ||
      typeof newPassword !== 'string' || newPassword.length < (actorId === targetId ? 12 : 6) || newPassword.length > 128 ||
      typeof sessionToken !== 'string' || !sessionToken || sessionToken.length > 128) return { error: 'invalid_password' }
  let oldHash = null
  if (isSelf) {
    const found = await client.execute({ sql: "SELECT password_hash FROM users WHERE id=? AND role='admin' AND is_active=1", args: [actorId] })
    oldHash = found.rows[0]?.password_hash
    if (!oldHash || !await verifyPassword(currentPassword, String(oldHash))) return { error: 'incorrect_password' }
  }
  const encoded = await passwordHash(newPassword)
  const transaction = await client.transaction('write')
  try {
    const timestamp = now()
    const actor = await transaction.execute({ sql: "SELECT users.id FROM users JOIN sessions ON sessions.user_id=users.id WHERE users.id=? AND users.role='admin' AND users.is_active=1 AND (? IS NULL OR users.password_hash=?) AND sessions.token_hash=? AND sessions.expires_at>? AND sessions.last_activity_at>?", args: [actorId, oldHash, oldHash, digest(sessionToken), timestamp, timestamp - SESSION_IDLE_MS] })
    if (!actor.rows.length) { await transaction.rollback(); return { error: 'reauthenticate' } }
    const target = await transaction.execute({ sql: 'SELECT id, role FROM users WHERE id=?', args: [targetId] })
    if (!target.rows.length) { await transaction.rollback(); return { error: 'not_found' } }
    if (actorId !== targetId && target.rows[0].role !== 'user') { await transaction.rollback(); return { error: 'forbidden' } }
    await transaction.execute({ sql: 'UPDATE users SET password_hash=? WHERE id=?', args: [encoded, targetId] })
    await transaction.execute({ sql: 'DELETE FROM sessions WHERE user_id=?', args: [targetId] })
    await transaction.execute({ sql: 'INSERT INTO security_audit (user_id,actor_user_id,action,created_at) VALUES (?,?,?,?)', args: [targetId, actorId, actorId === targetId ? 'admin_password_changed' : 'user_password_reset', now()] })
    await transaction.commit()
    return { ok: true }
  } catch (error) { await transaction.rollback(); throw error }
}

export async function createSession(userId) {
  const token = randomBytes(32).toString('base64url')
  const timestamp = now()
  await client.execute({ sql: 'INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_activity_at) VALUES (?, ?, ?, ?, ?)', args: [digest(token), userId, timestamp + SESSION_DAYS * 86400000, timestamp, timestamp] })
  return { token, expiresAt: timestamp + SESSION_DAYS * 86400000 }
}

export async function getSessionInfo(token) {
  if (!token || token.length > 128) return null
  const timestamp = now()
  const result = await client.execute({ sql: 'SELECT users.*, sessions.expires_at AS session_expires_at, sessions.last_activity_at AS session_activity_at FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND sessions.last_activity_at > ?', args: [digest(token), timestamp, timestamp - SESSION_IDLE_MS] })
  const row = result.rows[0]
  if (!row || !row.is_active) {
    await client.execute({ sql: 'DELETE FROM sessions WHERE token_hash = ? AND (expires_at <= ? OR last_activity_at <= ? OR user_id IN (SELECT id FROM users WHERE is_active=0))', args: [digest(token), timestamp, timestamp - SESSION_IDLE_MS] })
    return null
  }
  return { user: publicUser(row), idleExpiresAt: Math.min(Number(row.session_expires_at), Number(row.session_activity_at) + SESSION_IDLE_MS) }
}

export async function getUserForSession(token) {
  return (await getSessionInfo(token))?.user ?? null
}

export async function recordSessionActivity(token) {
  if (!token || token.length > 128) return null
  const timestamp = now()
  const updated = await client.execute({ sql: 'UPDATE sessions SET last_activity_at = MAX(last_activity_at, ?) WHERE token_hash = ? AND expires_at > ? AND last_activity_at > ? AND user_id IN (SELECT id FROM users WHERE is_active=1)', args: [timestamp, digest(token), timestamp, timestamp - SESSION_IDLE_MS] })
  return updated.rowsAffected ? getSessionInfo(token) : null
}

export async function deleteSession(token) {
  if (token) await client.execute({ sql: 'DELETE FROM sessions WHERE token_hash = ?', args: [digest(token)] })
}

export async function listUsers() {
  const result = await client.execute('SELECT id, username, role, credits_cents, is_active, created_at FROM users ORDER BY created_at DESC')
  return result.rows.map((row) => publicUser(row))
}

export async function adjustUserCredits(targetId, actorId, mode, amount, reason) {
  const amountCents = cents(amount)
  if (amountCents === null || (mode === 'adjust' && amountCents === 0) || !['set', 'adjust'].includes(mode)) return { error: 'invalid_amount' }
  if (typeof reason !== 'string' || reason.length > 200) return { error: 'invalid_reason' }
  const transaction = await client.transaction('write')
  try {
    const found = await transaction.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [targetId] })
    if (!found.rows.length) { await transaction.rollback(); return { error: 'not_found' } }
    const next = mode === 'set' ? amountCents : Number(found.rows[0].credits_cents) + amountCents
    if (next < 0 || next > MAX_CREDITS_CENTS) { await transaction.rollback(); return { error: 'out_of_range' } }
    const delta = next - Number(found.rows[0].credits_cents)
    await transaction.execute({ sql: 'UPDATE users SET credits_cents = ? WHERE id = ?', args: [next, targetId] })
    await transaction.execute({ sql: 'INSERT INTO credit_ledger (user_id, actor_user_id, amount_cents, balance_after_cents, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)', args: [targetId, actorId, delta, next, reason || (mode === 'set' ? 'Admin set credits' : 'Admin credit adjustment'), now()] })
    await transaction.commit()
    return { user: await getUserById(targetId), delta: delta / 100 }
  } catch (error) { await transaction.rollback(); throw error }
}

export async function setUserActive(targetId, actorId, isActive) {
  const found = await client.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [targetId] })
  if (!found.rows.length) return null
  const user = found.rows[0]
  if (user.role === 'admin' && !isActive) return { error: 'cannot_disable_admin' }
  await client.execute({ sql: 'UPDATE users SET is_active = ? WHERE id = ?', args: [isActive ? 1 : 0, targetId] })
  if (!isActive) await client.execute({ sql: 'DELETE FROM sessions WHERE user_id = ?', args: [targetId] })
  await audit(targetId, actorId, 0, Number(user.credits_cents), isActive ? 'Admin reactivated account' : 'Admin suspended account')
  return { user: await getUserById(targetId) }
}

export async function getUserLedger(userId, limit = 100) {
  const result = await client.execute({ sql: `SELECT l.id,l.amount_cents,l.balance_after_cents,l.reason,l.created_at,l.round_number,a.username AS actor_username
    FROM credit_ledger l LEFT JOIN users a ON a.id=l.actor_user_id WHERE l.user_id=? ORDER BY l.id DESC LIMIT ?`, args: [userId, limit] })
  return result.rows.map((row) => {
    const roundNumber = row.round_number === null ? null : Number(row.round_number)
    const rawReason = String(row.reason)
    let reason
    if (roundNumber) {
      reason = Number(row.amount_cents) < 0 ? 'Stake' : Number(row.amount_cents) > 0 ? 'Cashout' : 'Round update'
    } else {
      reason = /^Game stake/i.test(rawReason) ? 'Round stake'
        : /^Game payout/i.test(rawReason) ? 'Round cashout'
        : /^Round stake/i.test(rawReason) ? 'Round stake'
        : /^Round cashout/i.test(rawReason) ? 'Round cashout'
        : rawReason.replace(/ · [0-9a-f]{32}$/i, '')
    }
    return { id: Number(row.id), amount: Number(row.amount_cents) / 100, balanceAfter: Number(row.balance_after_cents) / 100, reason, actor: row.actor_username, createdAt: Number(row.created_at), roundNumber }
  })
}

export async function refillUserCredits(userId) {
  const found = await client.execute({ sql: 'SELECT * FROM users WHERE id=? AND is_active=1', args: [userId] })
  if (!found.rows.length) return null
  const active = await client.execute({ sql: "SELECT id FROM game_rounds WHERE user_id=? AND status='flying' LIMIT 1", args: [userId] })
  if (active.rows.length) return { error: 'round_active' }
  const delta = STARTING_CREDITS_CENTS - Number(found.rows[0].credits_cents)
  await client.execute({ sql: 'UPDATE users SET credits_cents=? WHERE id=?', args: [STARTING_CREDITS_CENTS, userId] })
  await audit(userId, userId, delta, STARTING_CREDITS_CENTS, 'Demo credit refill')
  return { credits: 1000 }
}

export async function startGameRound(userId, stake) {
  const stakeCents = cents(stake)
  if (stakeCents === null || stakeCents <= 0) return { error: 'invalid_stake' }
  if (Number(stake) < 100) return { error: 'minimum_stake' }
  const id = randomBytes(16).toString('hex')
  const draw = randomInt(0, 1000000) / 1000000
  const crashPoint = Math.min(20, Math.max(1.01, Math.floor((1 / (1 - draw)) * 100) / 100))
  const transaction = await client.transaction('write')
  try {
    const user = await transaction.execute({ sql: 'SELECT * FROM users WHERE id=? AND is_active=1', args: [userId] })
    if (!user.rows.length) { await transaction.rollback(); return { error: 'not_found' } }
    const active = await transaction.execute({ sql: "SELECT id, created_at, crash_point FROM game_rounds WHERE user_id=? AND status='flying'", args: [userId] })
    const checkedAt = now()
    let hasActiveRound = false
    for (const round of active.rows) {
      if (Math.exp(Math.max(0, checkedAt - Number(round.created_at)) / FLIGHT_CURVE_TIME_MS) >= Number(round.crash_point)) {
        await transaction.execute({ sql: "UPDATE game_rounds SET status='crashed' WHERE id=? AND user_id=? AND status='flying'", args: [String(round.id), userId] })
      } else {
        hasActiveRound = true
      }
    }
    if (hasActiveRound) { await transaction.commit(); return { error: 'round_active' } }
    if (stakeCents > Number(user.rows[0].credits_cents)) { await transaction.commit(); return { error: 'insufficient_credits' } }
    const balanceCents = Number(user.rows[0].credits_cents) - stakeCents
    const priorRounds = await transaction.execute({ sql: 'SELECT COUNT(*) AS count FROM game_rounds WHERE user_id=?', args: [userId] })
    const roundNumber = Number(priorRounds.rows[0].count) + 1
    const createdAt = now()
    await transaction.execute({ sql: 'UPDATE users SET credits_cents=? WHERE id=?', args: [balanceCents, userId] })
    await transaction.execute({ sql: "INSERT INTO game_rounds (id,user_id,stake_cents,crash_point,status,created_at,round_number) VALUES (?,?,?,?, 'flying',?,?)", args: [id, userId, stakeCents, crashPoint, createdAt, roundNumber] })
    await transaction.execute({ sql: 'INSERT INTO credit_ledger (user_id,actor_user_id,amount_cents,balance_after_cents,reason,created_at,round_number) VALUES (?,?,?,?,?,?,?)', args: [userId, userId, -stakeCents, balanceCents, `Round stake · Round #${roundNumber}`, createdAt, roundNumber] })
    await transaction.commit()
    return { round: { id, stake: stakeCents / 100, startedAt: createdAt, status: 'flying' }, balance: balanceCents / 100 }
  } catch (error) { await transaction.rollback(); throw error }
}

export async function getActiveGameRound(userId) {
  const result = await client.execute({ sql: "SELECT id FROM game_rounds WHERE user_id=? AND status='flying' LIMIT 1", args: [userId] })
  return result.rows.length ? getGameRound(userId, String(result.rows[0].id)) : null
}

export async function getGameRound(userId, roundId) {
  const found = await client.execute({ sql: 'SELECT * FROM game_rounds WHERE id=? AND user_id=?', args: [roundId, userId] })
  if (!found.rows.length) return null
  const row = found.rows[0]
  const user = await getUserById(userId)
  if (row.status === 'flying') {
    const multiplier = Math.exp(Math.max(0, now() - Number(row.created_at)) / FLIGHT_CURVE_TIME_MS)
    if (multiplier >= Number(row.crash_point)) {
      const update = await client.execute({ sql: "UPDATE game_rounds SET status='crashed' WHERE id=? AND status='flying'", args: [roundId] })
      if (!update.rowsAffected) return getGameRound(userId, roundId)
      return { id: roundId, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: 'crashed', crashPoint: Number(row.crash_point), multiplier: Number(row.crash_point), balance: user?.credits }
    }
    return { id: roundId, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: 'flying', multiplier, balance: user?.credits }
  }
  return { id: roundId, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: row.status, crashPoint: Number(row.crash_point), multiplier: row.cashed_out_at === null ? Number(row.crash_point) : Number(row.cashed_out_at), payout: Number(row.payout_cents) / 100, balance: user?.credits }
}

export async function cashOutGameRound(userId, roundId, requestedMultiplier) {
  const transaction = await client.transaction('write')
  let closed = false
  try {
    const current = await transaction.execute({ sql: 'SELECT * FROM game_rounds WHERE id=? AND user_id=?', args: [roundId, userId] })
    if (!current.rows.length) { await transaction.rollback(); closed = true; return { error: 'not_found' } }
    const row = current.rows[0]
    if (row.status !== 'flying') {
      await transaction.rollback()
      closed = true
      const round = await getGameRound(userId, roundId)
      return round?.status === 'cashed_out' ? { round, balance: round.balance } : { error: 'round_ended', round }
    }
    const serverMultiplier = Math.exp(Math.max(0, now() - Number(row.created_at)) / FLIGHT_CURVE_TIME_MS)
    if (serverMultiplier >= Number(row.crash_point)) {
      await transaction.execute({ sql: "UPDATE game_rounds SET status='crashed' WHERE id=? AND user_id=? AND status='flying'", args: [roundId, userId] })
      await transaction.commit()
      closed = true
      return { error: 'crashed', round: await getGameRound(userId, roundId) }
    }
    const requested = Number(requestedMultiplier)
    const requestedValue = Number.isFinite(requested) && requested >= 1 ? requested : serverMultiplier
    // Settle at the requested value when possible, never above the current server multiplier.
    // Both the stored value and payout use the same two-decimal multiplier shown to players.
    const multiplier = Math.floor(Math.min(requestedValue, serverMultiplier) * 100) / 100
    const rawPayoutCents = Number(row.stake_cents) * multiplier
    // Correct floating-point noise near an exact cent before flooring the payout.
    const payoutCents = Math.floor(rawPayoutCents + 2 * Number.EPSILON * Math.max(1, Math.abs(rawPayoutCents)))
    const user = await transaction.execute({ sql: 'SELECT credits_cents FROM users WHERE id=?', args: [userId] })
    const balanceCents = Number(user.rows[0].credits_cents) + payoutCents
    await transaction.execute({ sql: 'UPDATE users SET credits_cents=? WHERE id=?', args: [balanceCents, userId] })
    await transaction.execute({ sql: "UPDATE game_rounds SET status='cashed_out',cashed_out_at=?,payout_cents=? WHERE id=?", args: [multiplier, payoutCents, roundId] })
    const roundNumber = row.round_number === null ? null : Number(row.round_number)
    await transaction.execute({ sql: 'INSERT INTO credit_ledger (user_id,actor_user_id,amount_cents,balance_after_cents,reason,created_at,round_number) VALUES (?,?,?,?,?,?,?)', args: [userId, userId, payoutCents, balanceCents, roundNumber ? `Round cashout · Round #${roundNumber}` : 'Round cashout', now(), roundNumber] })
    await transaction.commit()
    closed = true
    return { round: { id: roundId, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: 'cashed_out', crashPoint: Number(row.crash_point), multiplier, payout: payoutCents / 100 }, balance: balanceCents / 100 }
  } catch (error) { if (!closed) await transaction.rollback(); throw error }
}

export async function getAuditMetrics() {
  const allRounds = await client.execute("SELECT stake_cents, payout_cents, status FROM game_rounds")
  let settledRounds = 0
  let wins = 0
  let losses = 0
  let totalStakedCents = 0
  let totalPaidCents = 0
  let activeStakedCents = 0

  for (const row of allRounds.rows) {
    const stakeCents = Number(row.stake_cents)
    const payoutCents = Number(row.payout_cents)
    if (row.status === 'flying') {
      activeStakedCents += stakeCents
      continue
    }
    settledRounds += 1
    totalStakedCents += stakeCents
    totalPaidCents += payoutCents
    if (row.status === 'cashed_out') wins += 1
    else losses += 1
  }

  const platformProfitCents = totalStakedCents - totalPaidCents
  const userProfitCents = totalPaidCents - totalStakedCents

  const usersResult = await client.execute('SELECT id, username, role, credits_cents, is_active, created_at FROM users ORDER BY credits_cents DESC')
  const perUser = []
  for (const user of usersResult.rows) {
    if (user.role === 'admin') continue
    const rounds = await client.execute({ sql: 'SELECT stake_cents, payout_cents, status FROM game_rounds WHERE user_id=?', args: [Number(user.id)] })
    let stakedCents = 0
    let paidCents = 0
    let activeCents = 0
    let userWins = 0
    let userLosses = 0
    for (const round of rounds.rows) {
      const stakeCents = Number(round.stake_cents)
      if (round.status === 'flying') { activeCents += stakeCents; continue }
      stakedCents += stakeCents
      paidCents += Number(round.payout_cents)
      if (round.status === 'cashed_out') userWins += 1
      else userLosses += 1
    }
    perUser.push({
      id: Number(user.id),
      username: String(user.username),
      credits: Number(user.credits_cents) / 100,
      isActive: Number(user.is_active) === 1,
      settledRounds: userWins + userLosses,
      wins: userWins,
      losses: userLosses,
      staked: stakedCents / 100,
      paidOut: paidCents / 100,
      activeStaked: activeCents / 100,
      profitLoss: (paidCents - stakedCents) / 100,
      platformProfit: (stakedCents - paidCents) / 100,
    })
  }

  return {
    settledRounds,
    wins,
    losses,
    staked: totalStakedCents / 100,
    paidOut: totalPaidCents / 100,
    activeStaked: activeStakedCents / 100,
    userProfitLoss: userProfitCents / 100,
    platformProfit: platformProfitCents / 100,
    perUser,
  }
}

export async function getGameHistory(userId, limit = 12) {
  const result = await client.execute({ sql: "SELECT id,stake_cents,crash_point,status,cashed_out_at,payout_cents,created_at FROM game_rounds WHERE user_id=? AND status!='flying' ORDER BY created_at DESC LIMIT ?", args: [userId, limit] })
  return result.rows.map((row) => { const crashPoint=Number(row.crash_point); const cashedOutAt=row.cashed_out_at === null ? null : Number(row.cashed_out_at); return { id: row.id, stake: Number(row.stake_cents) / 100, crashPoint, status: row.status, cashedOutAt, displayMultiplier: row.status === 'cashed_out' && cashedOutAt !== null ? cashedOutAt : crashPoint, payout: Number(row.payout_cents) / 100, createdAt: Number(row.created_at) } })
}

export { getUserById }
