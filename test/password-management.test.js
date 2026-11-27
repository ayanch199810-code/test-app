import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createClient } from '@libsql/client'

const directory = await mkdtemp(path.join(tmpdir(), 'aviator-password-test-'))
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

test('admins can reset users without reauthentication but must verify their own password', async () => {
  const admin = await store.createUser('test_admin', 'admin-password-old', 'admin')
  const otherAdmin = await store.createUser('other_admin', 'other-password-old', 'admin')
  const user = await store.createUser('test_user', 'user-password-old')
  const adminSession = await store.createSession(admin.id)
  const adminSession2 = await store.createSession(admin.id)
  const userSession = await store.createSession(user.id)
  const userSession2 = await store.createSession(user.id)
  const request = (route, token, body) => fetch(`${base}${route}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Cookie: `aviator_session=${token}` }, body: JSON.stringify(body),
  })
  const userRoute = `/api/admin/users/${user.id}/password`
  const reset = { newPassword: 'user-password-new' }
  assert.equal((await request(userRoute, 'invalid-session', reset)).status, 401)
  assert.equal((await request(userRoute, userSession.token, reset)).status, 403)
  assert.equal((await request(userRoute, adminSession.token, { newPassword: 'short' })).status, 400)
  assert.ok(await store.getUserForSession(userSession.token))
  assert.equal((await request(`/api/admin/users/${otherAdmin.id}/password`, adminSession.token, reset)).status, 403)
  assert.equal((await request(userRoute, adminSession.token, reset)).status, 200)
  assert.equal(await store.authenticate('test_user', 'user-password-old'), null)
  assert.equal((await store.authenticate('test_user', 'user-password-new')).id, user.id)
  assert.equal(await store.getUserForSession(userSession.token), null)
  assert.equal(await store.getUserForSession(userSession2.token), null)
  assert.ok(await store.getUserForSession(adminSession.token))

  const ownRoute = '/api/admin/password'
  assert.equal((await request(ownRoute, adminSession.token, { newPassword: 'admin-password-new' })).status, 400)
  assert.equal((await request(ownRoute, adminSession.token, { currentPassword: 'wrong', newPassword: 'admin-password-new' })).status, 403)
  assert.equal((await request(ownRoute, adminSession.token, { currentPassword: 'admin-password-old', newPassword: 'short' })).status, 400)
  const changed = await request(ownRoute, adminSession.token, { currentPassword: 'admin-password-old', newPassword: 'admin-password-new' })
  assert.equal(changed.status, 200)
  assert.match(changed.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal(await store.authenticate('test_admin', 'admin-password-old'), null)
  assert.equal((await store.authenticate('test_admin', 'admin-password-new')).id, admin.id)
  assert.equal(await store.getUserForSession(adminSession.token), null)
  assert.equal(await store.getUserForSession(adminSession2.token), null)
  assert.equal((await request(userRoute, adminSession.token, reset)).status, 401)
  const audit = await db.execute('SELECT action FROM security_audit ORDER BY id')
  assert.deepEqual(audit.rows.map((row) => row.action), ['user_password_reset', 'admin_password_changed'])
})