import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createClient } from '@libsql/client'

const directory = await mkdtemp(path.join(tmpdir(), 'aviator-crash-privacy-'))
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

test('active flights never reveal crash points through game endpoints', async () => {
  const user = await store.createUser('privacy_test', 'password123')
  const session = await store.createSession(user.id)
  const request = (route, method = 'GET', body) => fetch(`${base}${route}`, {
    method,
    headers: { Cookie: `aviator_session=${session.token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  for (const stake of [1, 50, 99.99, 99.999]) {
    const invalid = await request('/api/game/start', 'POST', { stake })
    assert.equal(invalid.status, 400)
    assert.match((await invalid.json()).error, /minimum stake is 100/i)
  }
  const started = await request('/api/game/start', 'POST', { stake: 100 })
  assert.equal(started.status, 201)
  assert.match(started.headers.get('cache-control'), /no-store/)
  const { round } = await started.json()
  assert.equal(round.status, 'flying')
  assert.equal('crashPoint' in round, false)
  assert.equal('crash_point' in round, false)

  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now(), round.id] })
  for (const route of ['/api/game/active', `/api/game/${round.id}`]) {
    const response = await request(route)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    const flying = (await response.json()).round
    assert.equal(flying.status, 'flying')
    assert.equal('crashPoint' in flying, false)
    assert.equal('crash_point' in flying, false)
  }
  assert.deepEqual((await (await request('/api/game/history')).json()).rounds, [])

  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=1.5, created_at=? WHERE id=?', args: [Date.now() - 10_000, round.id] })
  const crashed = (await (await request(`/api/game/${round.id}`)).json()).round
  assert.equal(crashed.status, 'crashed')
  assert.equal(crashed.crashPoint, 1.5)
  assert.equal((await (await request('/api/game/history')).json()).rounds[0].crashPoint, 1.5)

  const next = (await (await request('/api/game/start', 'POST', { stake: 100 })).json()).round
  await db.execute({ sql: 'UPDATE game_rounds SET crash_point=20, created_at=? WHERE id=?', args: [Date.now() - 6000, next.id] })
  const cashout = await request(`/api/game/${next.id}/cashout`, 'POST', { multiplier: 1.5 })
  assert.equal(cashout.status, 200)
  const settled = (await cashout.json()).round
  assert.equal(settled.status, 'cashed_out')
  assert.equal(settled.multiplier, 1.5)
  assert.equal(settled.crashPoint, 20)
})