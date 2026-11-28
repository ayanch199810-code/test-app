import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createClient } from '@libsql/client'

const directory = await mkdtemp(path.join(tmpdir(), 'aviator-idle-test-'))
const url = `file:${path.join(directory, 'test.sqlite')}`
process.env.TURSO_DATABASE_URL = url
process.env.VERCEL = '1'
process.env.ADMIN_USERNAME = ''
process.env.ADMIN_PASSWORD = ''
delete process.env.TURSO_AUTH_TOKEN
const store = await import('../server/turso-store.js')
const { app } = await import('../server/index.js')
const db = createClient({ url })
const server = app.listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
const base = `http://127.0.0.1:${server.address().port}`

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
  await rm(directory, { recursive: true, force: true })
})

test('only explicit activity extends a session; idle and absolute expiry are enforced', async () => {
  const user = await store.createUser('idle_user', 'password123')
  const session = await store.createSession(user.id)
  const hash = createHash('sha256').update(session.token).digest('hex')
  const headers = { Cookie: `aviator_session=${session.token}` }
  const request = (route, method = 'GET') => fetch(`${base}${route}`, { method, headers })
  const setLastActivity = (time) => db.execute({ sql: 'UPDATE sessions SET last_activity_at=? WHERE token_hash=?', args: [time, hash] })

  const oldActivity = Date.now() - 240_000
  await setLastActivity(oldActivity)
  const checked = await request('/api/auth/me')
  assert.equal(checked.status, 200)
  const remaining = (await checked.json()).idleRemainingMs
  assert.ok(remaining > 0 && remaining <= 60_000)
  assert.equal((await request('/api/game/active')).status, 200)
  assert.equal(Number((await db.execute({ sql: 'SELECT last_activity_at FROM sessions WHERE token_hash=?', args: [hash] })).rows[0].last_activity_at), oldActivity)

  const activity = await request('/api/auth/activity', 'POST')
  assert.equal(activity.status, 200)
  assert.ok((await activity.json()).idleRemainingMs > 290_000)
  assert.ok(Number((await db.execute({ sql: 'SELECT last_activity_at FROM sessions WHERE token_hash=?', args: [hash] })).rows[0].last_activity_at) > oldActivity)

  await setLastActivity(Date.now() - 300_001)
  assert.equal((await request('/api/auth/activity', 'POST')).status, 401)
  assert.equal((await request('/api/auth/me')).status, 401)

  const absolute = await store.createSession(user.id)
  const absoluteHash = createHash('sha256').update(absolute.token).digest('hex')
  await db.execute({ sql: 'UPDATE sessions SET expires_at=? WHERE token_hash=?', args: [Date.now() - 1, absoluteHash] })
  assert.equal(await store.recordSessionActivity(absolute.token), null)
  assert.equal(await store.getUserForSession(absolute.token), null)
})