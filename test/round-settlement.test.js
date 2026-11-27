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
  const first = await store.startGameRound(user.id, 50)
  assert.equal(first.round.status, 'flying')

  // Make a genuinely live round deterministic regardless of the random draw.
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now(), first.round.id] })
  assert.equal((await store.startGameRound(user.id, 50)).error, 'round_active')

  // Simulate a locally displayed crash that was never polled by the browser.
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=1.01, created_at=? WHERE id=?', args: [Date.now() - 2000, first.round.id] })
  const second = await store.startGameRound(user.id, 50)
  assert.equal(second.round.status, 'flying')
  assert.equal(second.balance, 900)
  assert.equal((await store.getGameRound(user.id, first.round.id)).status, 'crashed')

  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=1.01, created_at=? WHERE id=?', args: [Date.now() - 2000, second.round.id] })
  assert.equal((await store.startGameRound(user.id, 10000)).error, 'insufficient_credits')
  assert.equal((await store.getGameRound(user.id, second.round.id)).status, 'crashed')
})