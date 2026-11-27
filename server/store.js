import { createHash, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { chmodSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const scrypt = promisify(scryptCallback)
const SESSION_DAYS = 30
const STARTING_CREDITS_CENTS = 100_000
const MAX_CREDITS_CENTS = 1_000_000_000
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data'))
mkdirSync(dataDirectory, { recursive: true, mode: 0o700 })
chmodSync(dataDirectory, 0o700)

const databasePath = path.resolve(process.env.DATABASE_PATH || path.join(dataDirectory, 'aviator.sqlite'))
mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 })
const db = new DatabaseSync(databasePath)
chmodSync(databasePath, 0o600)
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')

function transaction(work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    credits_cents INTEGER NOT NULL DEFAULT ${STARTING_CREDITS_CENTS} CHECK (credits_cents >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS credit_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    amount_cents INTEGER NOT NULL,
    balance_after_cents INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS credit_ledger_user_id_idx ON credit_ledger(user_id, id DESC);
  CREATE TABLE IF NOT EXISTS game_rounds (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stake_cents INTEGER NOT NULL CHECK (stake_cents > 0),
    crash_point REAL NOT NULL CHECK (crash_point >= 1.01),
    status TEXT NOT NULL DEFAULT 'flying' CHECK (status IN ('flying', 'cashed_out', 'crashed')),
    cashed_out_at REAL,
    payout_cents INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS game_rounds_user_created_idx ON game_rounds(user_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_round_per_user ON game_rounds(user_id) WHERE status = 'flying';
`)

const now = () => Date.now()
const publicUser = (row) => row ? {
  id: Number(row.id),
  username: row.username,
  role: row.role,
  credits: Number(row.credits_cents) / 100,
  isActive: Boolean(row.is_active),
  createdAt: Number(row.created_at),
} : null

function asCreditsCents(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || Math.abs(number) > MAX_CREDITS_CENTS / 100) return null
  return Math.round(number * 100)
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
    const salt = Buffer.from(saltHex, 'hex')
    const expected = Buffer.from(hashHex, 'hex')
    if (salt.length !== 16 || expected.length !== 64) return false
    const actual = await scrypt(password, salt, expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
    return timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

function sessionDigest(token) {
  return createHash('sha256').update(token).digest('hex')
}

function auditCredit(userId, actorUserId, amountCents, balanceAfterCents, reason, createdAt = now()) {
  db.prepare(`INSERT INTO credit_ledger (user_id, actor_user_id, amount_cents, balance_after_cents, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(userId, actorUserId, amountCents, balanceAfterCents, reason, createdAt)
}

export async function createUser(username, password, role = 'user') {
  const createdAt = now()
  const encoded = await passwordHash(password)
  const insert = () => transaction(() => {
    const result = db.prepare(`INSERT INTO users (username, password_hash, role, credits_cents, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(username, encoded, role, STARTING_CREDITS_CENTS, createdAt)
    const id = Number(result.lastInsertRowid)
    auditCredit(id, id, STARTING_CREDITS_CENTS, STARTING_CREDITS_CENTS, 'Welcome play credits', createdAt)
    return getUserById(id)
  })
  return insert()
}

export function getUserById(id) {
  return publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id))
}

export async function authenticate(username, password) {
  const row = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username)
  const encoded = row?.password_hash ?? await passwordHash('invalid-login-password')
  const valid = await verifyPassword(password, encoded)
  return valid && row && row.is_active ? publicUser(row) : null
}

export function createSession(userId) {
  const token = randomBytes(32).toString('base64url')
  const timestamp = now()
  const expiresAt = timestamp + SESSION_DAYS * 24 * 60 * 60 * 1000
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sessionDigest(token), userId, expiresAt, timestamp)
  return { token, expiresAt }
}

export function getUserForSession(token) {
  if (!token || token.length > 128) return null
  const row = db.prepare(`SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?`).get(sessionDigest(token), now())
  if (!row || !row.is_active) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionDigest(token))
    return null
  }
  return publicUser(row)
}

export function deleteSession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionDigest(token))
}

export function bootstrapAdmin(username, password) {
  if (!username || !password) return
  const existing = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get()
  if (existing) return
  const validUsername = /^[a-zA-Z0-9_.-]{3,24}$/.test(username)
  if (!validUsername || password.length < 12 || password.length > 128) {
    throw new Error('ADMIN_USERNAME must be 3-24 letters/numbers/._- and ADMIN_PASSWORD must be 12-128 characters')
  }
  return createUser(username, password, 'admin')
}

export function listUsers() {
  return db.prepare(`SELECT id, username, role, credits_cents, is_active, created_at
    FROM users ORDER BY created_at DESC`).all().map((row) => ({
    id: Number(row.id),
    username: row.username,
    role: row.role,
    credits: Number(row.credits_cents) / 100,
    isActive: Boolean(row.is_active),
    createdAt: Number(row.created_at),
  }))
}

export function adjustUserCredits(targetUserId, actorUserId, mode, amount, reason) {
  const amountCents = asCreditsCents(amount)
  if (amountCents === null || (mode === 'adjust' && amountCents === 0) || !['set', 'adjust'].includes(mode)) {
    return { error: 'invalid_amount' }
  }
  if (reason.length > 200) return { error: 'invalid_reason' }

  const run = () => transaction(() => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId)
    if (!user) return { error: 'not_found' }
    const nextBalance = mode === 'set' ? amountCents : Number(user.credits_cents) + amountCents
    if (nextBalance < 0 || nextBalance > MAX_CREDITS_CENTS) return { error: 'out_of_range' }
    const delta = nextBalance - Number(user.credits_cents)
    db.prepare('UPDATE users SET credits_cents = ? WHERE id = ?').run(nextBalance, targetUserId)
    auditCredit(targetUserId, actorUserId, delta, nextBalance, reason || (mode === 'set' ? 'Admin set credits' : 'Admin credit adjustment'))
    return { user: getUserById(targetUserId), delta: delta / 100 }
  })
  return run()
}

export function refillUserCredits(userId) {
  const run = () => transaction(() => {
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(userId)
    if (!user) return null
      const active = db.prepare("SELECT id FROM game_rounds WHERE user_id = ? AND status = 'flying'").get(userId)
    if (active) return { error: 'round_active' }
    const delta = STARTING_CREDITS_CENTS - Number(user.credits_cents)
    db.prepare('UPDATE users SET credits_cents = ? WHERE id = ?').run(STARTING_CREDITS_CENTS, userId)
    auditCredit(userId, userId, delta, STARTING_CREDITS_CENTS, 'Demo credit refill')
    return { credits: STARTING_CREDITS_CENTS / 100 }
  })
  return run()
}

export function setUserActive(targetUserId, actorUserId, isActive) {
  const update = () => transaction(() => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(targetUserId)
    if (!user) return null
    if (user.role === 'admin' && !isActive) return { error: 'cannot_disable_admin' }
    db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, targetUserId)
    if (!isActive) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetUserId)
    db.prepare(`INSERT INTO credit_ledger (user_id, actor_user_id, amount_cents, balance_after_cents, reason, created_at)
      VALUES (?, ?, 0, ?, ?, ?)`).run(targetUserId, actorUserId, user.credits_cents, isActive ? 'Admin reactivated account' : 'Admin suspended account', now())
    return { user: getUserById(targetUserId) }
  })
  return update()
}

export function getUserLedger(userId, limit = 100) {
  return db.prepare(`SELECT credit_ledger.id, credit_ledger.amount_cents, credit_ledger.balance_after_cents,
      credit_ledger.reason, credit_ledger.created_at, actor.username AS actor_username
    FROM credit_ledger LEFT JOIN users AS actor ON actor.id = credit_ledger.actor_user_id
    WHERE credit_ledger.user_id = ? ORDER BY credit_ledger.id DESC LIMIT ?`).all(userId, limit).map((row) => ({
    id: Number(row.id),
    amount: Number(row.amount_cents) / 100,
    balanceAfter: Number(row.balance_after_cents) / 100,
    reason: row.reason,
    actor: row.actor_username,
    createdAt: Number(row.created_at),
  }))
}

export function startGameRound(userId, stake) {
  const stakeCents = asCreditsCents(stake)
  if (stakeCents === null || stakeCents <= 0) return { error: 'invalid_stake' }
  const id = randomBytes(16).toString('hex')
  const createdAt = now()
  const draw = randomInt(0, 1_000_000) / 1_000_000
  const crashPoint = Math.min(20, Math.max(1.01, Math.floor((1 / (1 - draw)) * 100) / 100))
  const run = () => transaction(() => {
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(userId)
    if (!user) return { error: 'not_found' }
    const active = db.prepare("SELECT id FROM game_rounds WHERE user_id = ? AND status = 'flying'").get(userId)
    if (active) return { error: 'round_active' }
    if (stakeCents > Number(user.credits_cents)) return { error: 'insufficient_credits' }
    const balanceCents = Number(user.credits_cents) - stakeCents
    db.prepare('UPDATE users SET credits_cents = ? WHERE id = ?').run(balanceCents, userId)
    db.prepare(`INSERT INTO game_rounds (id, user_id, stake_cents, crash_point, status, created_at)
      VALUES (?, ?, ?, ?, 'flying', ?)`).run(id, userId, stakeCents, crashPoint, createdAt)
    auditCredit(userId, userId, -stakeCents, balanceCents, `Game stake · ${id}`, createdAt)
    return { round: { id, stake: stakeCents / 100, startedAt: createdAt, status: 'flying' }, balance: balanceCents / 100 }
  })
  try {
    return run()
  } catch (error) {
    if (String(error.message).includes('one_active_round_per_user')) return { error: 'round_active' }
    throw error
  }
}

function settleCrash(row) {
  const timestamp = now()
  db.prepare("UPDATE game_rounds SET status = 'crashed' WHERE id = ? AND status = 'flying'").run(row.id)
  return { id: row.id, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: 'crashed', crashPoint: Number(row.crash_point), multiplier: Number(row.crash_point), balance: getUserById(row.user_id).credits }
}

export function getGameRound(userId, roundId) {
  const run = () => transaction(() => {
    const row = db.prepare('SELECT * FROM game_rounds WHERE id = ? AND user_id = ?').get(roundId, userId)
    if (!row) return null
    if (row.status === 'flying') {
      const multiplier = Math.exp(Math.max(0, now() - Number(row.created_at)) / 8500)
      if (multiplier >= Number(row.crash_point)) return settleCrash(row)
      return { id: row.id, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: row.status, multiplier, balance: getUserById(userId).credits }
    }
    return { id: row.id, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: row.status, crashPoint: Number(row.crash_point), multiplier: row.cashed_out_at ?? Number(row.crash_point), payout: Number(row.payout_cents) / 100, balance: getUserById(userId).credits }
  })
  return run()
}

export function getActiveGameRound(userId) {
  const row = db.prepare("SELECT id FROM game_rounds WHERE user_id = ? AND status = 'flying'").get(userId)
  return row ? getGameRound(userId, row.id) : null
}

export function cashOutGameRound(userId, roundId) {
  const run = () => transaction(() => {
    const row = db.prepare('SELECT * FROM game_rounds WHERE id = ? AND user_id = ?').get(roundId, userId)
    if (!row) return { error: 'not_found' }
    if (row.status !== 'flying') return { error: 'round_ended', round: {
      id: row.id,
      stake: Number(row.stake_cents) / 100,
      startedAt: Number(row.created_at),
      status: row.status,
      crashPoint: Number(row.crash_point),
      multiplier: row.cashed_out_at ?? Number(row.crash_point),
      payout: Number(row.payout_cents) / 100,
      balance: getUserById(userId).credits,
    } }
    const multiplier = Math.exp(Math.max(0, now() - Number(row.created_at)) / 8500)
    if (multiplier >= Number(row.crash_point)) return { error: 'crashed', round: settleCrash(row) }
    const payoutCents = Math.floor(Number(row.stake_cents) * multiplier)
    const user = db.prepare('SELECT credits_cents FROM users WHERE id = ?').get(userId)
    const balanceCents = Number(user.credits_cents) + payoutCents
    db.prepare('UPDATE users SET credits_cents = ? WHERE id = ?').run(balanceCents, userId)
    db.prepare(`UPDATE game_rounds SET status = 'cashed_out', cashed_out_at = ?, payout_cents = ? WHERE id = ?`)
      .run(multiplier, payoutCents, roundId)
    auditCredit(userId, userId, payoutCents, balanceCents, `Game payout · ${roundId}`)
    return { round: { id: row.id, stake: Number(row.stake_cents) / 100, startedAt: Number(row.created_at), status: 'cashed_out', multiplier, payout: payoutCents / 100 }, balance: balanceCents / 100 }
  })
  return run()
}

export function getGameHistory(userId, limit = 12) {
  return db.prepare(`SELECT id, stake_cents, crash_point, status, cashed_out_at, payout_cents, created_at
    FROM game_rounds WHERE user_id = ? AND status != 'flying' ORDER BY created_at DESC LIMIT ?`).all(userId, limit).map((row) => ({
    id: row.id,
    stake: Number(row.stake_cents) / 100,
    crashPoint: Number(row.crash_point),
    status: row.status,
    cashedOutAt: row.cashed_out_at === null ? null : Number(row.cashed_out_at),
    payout: Number(row.payout_cents) / 100,
    createdAt: Number(row.created_at),
  }))
}
