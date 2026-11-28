import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createClient } from '@libsql/client'

const directory = await mkdtemp(path.join(tmpdir(), 'aviator-round-test-'))
const url = `file:${path.join(directory, 'test.sqlite')}`
process.env.TURSO_DATABASE_URL = url
delete process.env.TURSO_AUTH_TOKEN
const store = await import('../server/turso-store.js')
const db = createClient({ url })

after(async () => {
  db.close()
  await rm(directory, { recursive: true, force: true })
})

test('new rounds settle expired flights but do not replace live flights', async () => {
  const user = await store.createUser('round_test', 'password123', 'user', 1000)
  const first = await store.startGameRound(user.id, 100)
  assert.equal(first.round.status, 'flying')

  // Make a genuinely live round deterministic regardless of the random draw.
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now(), first.round.id] })
  assert.equal((await store.startGameRound(user.id, 100)).error, 'round_active')

  // Simulate a locally displayed crash that was never polled by the browser.
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=1.01, created_at=? WHERE id=?', args: [Date.now() - 2000, first.round.id] })
  const second = await store.startGameRound(user.id, 100)
  assert.equal(second.round.status, 'flying')
  assert.equal(second.balance, 800)
  assert.equal((await store.getGameRound(user.id, first.round.id)).status, 'crashed')

  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=1.01, created_at=? WHERE id=?', args: [Date.now() - 2000, second.round.id] })
  assert.equal((await store.startGameRound(user.id, 10000)).error, 'insufficient_credits')
  assert.equal((await store.getGameRound(user.id, second.round.id)).status, 'crashed')
})

test('cash-out is idempotent and later crash checks cannot reverse a win', async () => {
  const user = await store.createUser('cashout_test', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now() - 6000, started.round.id] })
  const first = await store.cashOutGameRound(user.id, started.round.id, 1.5)
  assert.equal(first.round.status, 'cashed_out')
  assert.equal(first.round.multiplier, 1.5)
  assert.equal(first.round.payout, 150)
  assert.equal(first.balance, 1050)

  // Even well beyond the crash point, the already-paid result stays a win.
  await db.execute({ sql: 'UPDATE game_rounds SET created_at=? WHERE id=?', args: [Date.now() - 100_000, started.round.id] })
  const retry = await store.cashOutGameRound(user.id, started.round.id, 1.5)
  assert.equal(retry.round.status, 'cashed_out')
  assert.equal(retry.round.payout, 150)
  assert.equal(retry.balance, 1050)
  assert.equal((await store.getGameRound(user.id, started.round.id)).status, 'cashed_out')
  assert.equal((await store.getUserLedger(user.id)).filter((entry) => entry.reason === 'Cashout').length, 1)
})

test('a confirmed 1.00 multiplier settles at the displayed value', async () => {
  const user = await store.createUser('early_cashout', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now() - 1000, started.round.id] })
  const cashout = await store.cashOutGameRound(user.id, started.round.id, 1)
  assert.equal(cashout.round.status, 'cashed_out')
  assert.equal(cashout.round.multiplier, 1)
  assert.equal(cashout.round.payout, 100)
  assert.equal(cashout.balance, 1000)
})

test('a browser estimate ahead of the server cannot increase the payout', async () => {
  const user = await store.createUser('estimate_test', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  const fixedStart = 1_000_000
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=2, created_at=? WHERE id=?', args: [fixedStart, started.round.id] })
  const originalNow = Date.now
  try {
    Date.now = () => fixedStart + Math.ceil(9000 * Math.log(1.25))
    const result = await store.cashOutGameRound(user.id, started.round.id, 1.5)
    assert.equal(result.round.status, 'cashed_out')
    assert.equal(result.round.multiplier, 1.25)
    assert.equal(result.round.payout, 125)
  } finally { Date.now = originalNow }
})

test('ahead-of-server requests use a two-decimal multiplier for display and payout', async () => {
  const user = await store.createUser('precision_test', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  const fixedStart = 1_000_000
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=2, created_at=? WHERE id=?', args: [fixedStart, started.round.id] })
  const originalNow = Date.now
  try {
    Date.now = () => fixedStart + Math.ceil(9000 * Math.log(1.234))
    const result = await store.cashOutGameRound(user.id, started.round.id, 1.5)
    assert.equal(result.round.multiplier, 1.23)
    assert.equal(result.round.payout, 123)
    assert.equal(result.balance, 1023)
  } finally { Date.now = originalNow }
})

test('cash-out at 1.63 pays the correct cent amount', async () => {
  const user = await store.createUser('cent_test', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now() - 6000, started.round.id] })
  const result = await store.cashOutGameRound(user.id, started.round.id, 1.63)
  assert.equal(result.round.multiplier, 1.63)
  assert.equal(result.round.payout, 163)
})

test('polling concurrently with cash-out cannot overwrite the paid result', async () => {
  const user = await store.createUser('race_test', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now() - 6000, started.round.id] })
  const [cashout, ...polls] = await Promise.all([
    store.cashOutGameRound(user.id, started.round.id, 1.5),
    ...Array.from({ length: 5 }, () => store.getGameRound(user.id, started.round.id)),
  ])
  assert.equal(cashout.round.status, 'cashed_out')
  assert.ok(polls.every((round) => round.status === 'flying' || round.status === 'cashed_out'))
  assert.equal((await store.getGameRound(user.id, started.round.id)).status, 'cashed_out')
  assert.equal((await store.getUserLedger(user.id)).filter((entry) => entry.reason === 'Cashout').length, 1)
})

test('cash-out is rejected at or after the server crash boundary', async () => {
  const user = await store.createUser('boundary_test', 'password123', 'user', 1000)
  const started = await store.startGameRound(user.id, 100)
  const fixedStart = 1_000_000
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=2, created_at=? WHERE id=?', args: [fixedStart, started.round.id] })
  const originalNow = Date.now
  try {
    Date.now = () => fixedStart + Math.ceil(9000 * Math.log(2))
    const result = await store.cashOutGameRound(user.id, started.round.id, 1.5)
    assert.equal(result.error, 'crashed')
    assert.equal(result.round.status, 'crashed')
    assert.equal(result.round.crashPoint, 2)
    assert.equal(result.round.balance, 900)
    assert.equal((await store.cashOutGameRound(user.id, started.round.id, 1.5)).round.status, 'crashed')
  } finally { Date.now = originalNow }
})