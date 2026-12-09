import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

// Never report a request, response, cookie, password or mail body, even on failure.
const [fixtures, apiPort, mailPort, failure, sessionFixtures] = process.argv.slice(2)
const origin = port => {
  if (!/^\d{4,5}$/.test(port) || +port > 65535) throw new Error('Invalid local test port')
  return `http://127.0.0.1:${port}`
}
const api = origin(apiPort), mailbox = origin(mailPort)
const [admin, support] = JSON.parse(readFileSync(fixtures, 'utf8'))
const { live: liveToken, expired: expiredToken } = JSON.parse(readFileSync(sessionFixtures, 'utf8'))
// Compliant with the private policy (10–50, upper/lower/digit/symbol) by
// construction, so a random draw can never make the suite flaky.
const passphrase = () => 'Aa1!' + randomBytes(24).toString('base64url')
let currentControl = 'setup'

function check(condition) {
  if (!condition) throw new Error('contract mismatch')
}
async function control(name, run) {
  currentControl = name
  await run()
  console.log(`PASS ${name}`)
}
async function request(path, status, { method = 'GET', cookie, body } = {}) {
  const response = await fetch(api + path, { method, redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { origin: api, ...(body && { 'content-type': 'application/json' }), ...(cookie && { cookie }) },
    body: body && JSON.stringify(body) })
  if (response.status !== status) {
    // Status numbers are safe; do not print URLs, headers or API errors.
    console.error(`HTTP ${response.status} (expected ${status})`)
    throw new Error('status mismatch')
  }
  return response
}
const post = (action, status, body, cookie) => request(`/api/identity/${action}`, status, { method: 'POST', body, cookie })
async function login({ email, password }) {
  const response = await post('login', 204, { email, password })
  const header = response.headers.get('set-cookie') ?? ''
  check(/;\s*HttpOnly(?:;|$)/i.test(header) && /;\s*SameSite=Strict(?:;|$)/i.test(header))
  check(!/;\s*Domain=/i.test(header) && /;\s*Path=\/(?:;|$)/i.test(header))
  check(/;\s*Max-Age=15552000(?:;|$)/i.test(header))
  const cookie = header.split(';')[0]
  check(/^crm-dev-session=[\w-]{43}$/.test(cookie))
  return cookie
}
async function mailJSON(path) {
  const res = await fetch(mailbox + path, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  check(res.ok)
  return res.json()
}
async function recoveredToken() {
  for (let i = 0; i < 60; i++) {
    const { messages } = await mailJSON('/api/v1/messages')
    if (messages.length) {
      check(messages.length === 1 && messages[0].To.length === 1 && messages[0].To[0].Address === support.email)
      const message = await mailJSON('/api/v1/message/' + encodeURIComponent(messages[0].ID))
      const link = message.Text.match(/https?:\/\/\S+/g)
      check(link?.length === 1)
      const url = new URL(link[0])
      check(url.origin === api && url.pathname === '/recuperar-clave' && !url.search && /^#reset=[\w-]{43}$/.test(url.hash))
      return url.hash.slice('#reset='.length)
    }
    await delay(500)
  }
  throw new Error('Mail deadline exceeded')
}

async function run() {
  let adminCookie, cookie, token
  const nextPassword = passphrase()
  await control('anonymous', () => request('/api/me', 401))
  await control('login', async () => {
    await post('login', 401, { email: support.email, password: passphrase() })
    adminCookie = await login(admin)
    cookie = await login(support)
  })
  await control('identity', async () => {
    for (const [session, user] of [[adminCookie, admin], [cookie, support]]) {
      const { data } = await (await request('/api/me', 200, { cookie: session })).json()
      check(data.id === (failure === 'private-identity' ? 'deliberate-mismatch' : user.id))
      check(data.email === user.email && data.role_key === user.role && data.permissions.includes('ticket.read'))
      check(data.permissions.includes('admin.viewAccounts') === (user.role === 'admin'))
    }
  })
  await control('session-renewal', async () => {
    const live = 'crm-dev-session=' + liveToken
    const res = await request('/api/me', 200, { cookie: live })
    const header = res.headers.get('set-cookie') ?? ''
    check(header.startsWith(live + ';'))
    check(/;\s*HttpOnly(?:;|$)/i.test(header) && /;\s*SameSite=Strict(?:;|$)/i.test(header))
    const expiry = Date.parse(header.match(/;\s*Expires=([^;]+)/i)?.[1] ?? '')
    check(expiry > Date.now() + 179 * 24 * 60 * 60 * 1000)
    const expired = await request('/api/me', 401, { cookie: 'crm-dev-session=' + expiredToken })
    check(!expired.headers.get('set-cookie'))
    await post('logout', 204, {}, live)
    await request('/api/me', 401, { cookie: live })
  })
  await control('permissions', async () => {
    const { data } = await (await request('/api/users', 200, { cookie: adminCookie })).json()
    check(data.some(u => u.id === support.id))
    await request('/api/users', 403, { cookie })
  })
  await control('suspension', async () => {
    for (const suspend of [true, false]) {
      await request(`/api/users/${support.id}`, 200, { method: 'PATCH', cookie: adminCookie, body: { suspend } })
      await request('/api/me', 401, { cookie })
    }
    cookie = await login(support)
  })
  await control('logout', async () => {
    const response = await post('logout', 204, {}, cookie)
    check(/;\s*Max-Age=0(?:;|$)/i.test(response.headers.get('set-cookie') ?? ''))
    await request('/api/me', 401, { cookie }) // Keep the old cookie deliberately.
    cookie = await login(support)
    await request('/api/me', 200, { cookie })
  })
  await control('recovery-request', async () => {
    const ask = async email => (await post('forgot', 202, { email })).text()
    check(await ask('absent@example.invalid') === await ask(support.email))
  })
  await control('recovery-mail', async () => { token = await recoveredToken() })
  await control('reset-once', async () => {
    await post('reset', 204, { token, password: nextPassword })
    await post('reset', 400, { token, password: passphrase() })
  })
  await control('credential-rotation', async () => {
    await request('/api/me', 401, { cookie })
    await post('login', 401, { email: support.email, password: support.password })
    const fresh = await login({ ...support, password: nextPassword })
    const { data } = await (await request('/api/me', 200, { cookie: fresh })).json()
    check(data.id === support.id)
  })
}

run().catch(() => { console.error(`FAIL ${currentControl}`); process.exitCode = 1 })
