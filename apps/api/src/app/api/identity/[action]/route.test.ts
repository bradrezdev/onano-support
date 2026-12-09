import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { hashPassword, tokenDigest } from '@/services/private-auth/crypto'
import { sessionSeconds } from '@/services/private-auth/policy'
const db = vi.hoisted(() => ({ allow: vi.fn(), lookup: vi.fn(), openSession: vi.fn(), closeSession: vi.fn(), startReset: vi.fn(), finishReset: vi.fn(), canReset: vi.fn() }))
vi.mock('@/services/private-auth/repository', () => db)
const mail = vi.hoisted(() => vi.fn())
vi.mock('@/services/private-auth/mail', () => ({ deliver: mail, mailConfigured: () => true }))
const queue = vi.hoisted(() => [] as Array<() => Promise<void>>)
vi.mock('next/server', async (load) => ({ ...await load<typeof import('next/server')>(), after: (job: () => Promise<void>) => queue.push(job) }))
const origin = 'https://crm.example.test'
const email = 'operator@example.test'
const password = 'Aa1! only synthetic test data'
function post(action: string, body: unknown, headers: Record<string,string> = {}) {
  return POST(new Request(origin+'/api/identity/'+action, {method: 'POST',headers: {'content-type':'application/json',origin,...headers},body:JSON.stringify(body)}),{params:Promise.resolve({action})})
}
beforeEach(() => { vi.resetAllMocks(); queue.length=0; vi.stubEnv('CRM_WEB_ORIGIN',origin); db.allow.mockResolvedValue(true) })
afterEach(() => vi.unstubAllEnvs())
describe('private auth HTTP boundary', () => {
  it('refuses cross-origin login and logout without touching credentials', async () => {
    expect((await post('login',{email,password},{origin:'https://other.test'})).status).toBe(403)
    expect((await post('logout',{}, {origin:''})).status).toBe(403)
    expect(db.lookup).not.toHaveBeenCalled(); expect(db.closeSession).not.toHaveBeenCalled()
  })
  it('serves the identity endpoints in every mode', async () => {
    expect((await post('login',{email,password})).status).toBe(401)
  })
  it('authenticates with a scoped HttpOnly cookie; never returns a token/hash in JSON', async () => {
    db.lookup.mockResolvedValue({id:'user',password_hash:await hashPassword(password),version:1})
    db.openSession.mockResolvedValue(true)
    const res=await post('login',{email,password})
    expect(res.status).toBe(204); expect(await res.text()).toBe('')
    const cookie=res.headers.get('set-cookie')!
    expect(cookie).toMatch(/__Host-crm-session=/); expect(cookie).toMatch(/HttpOnly/i); expect(cookie).toMatch(/Secure/i); expect(cookie).toMatch(/SameSite=Strict/i)
    expect(cookie).toContain(`Max-Age=${sessionSeconds}`)
    const raw=cookie.split(';')[0].split('=')[1]
    expect(db.openSession).toHaveBeenCalledWith('user',1,tokenDigest(raw))
    const logout=await post('logout',{}, {cookie:cookie.split(';')[0]})
    expect(logout.status).toBe(204); expect(db.closeSession).toHaveBeenCalledWith(tokenDigest(raw)); expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
  })
  it('never downgrades invalid credentials or issues a session after a concurrent reset', async () => {
    const unknown=await post('login',{email,password}); expect(unknown.status).toBe(401)
    db.lookup.mockResolvedValue({id:'user',password_hash:await hashPassword(password),version:1})
    expect((await post('login',{email,password:'not my password'})).status).toBe(401)
    expect((await post('login',{email,password})).status).toBe(401)
    expect(unknown.headers.get('set-cookie')).toBeNull()
  })
  it('throttles before password work and returns the same recovery reply',async()=>{
    db.allow.mockResolvedValue(false)
    expect((await post('login',{email,password})).status).toBe(429)
    expect(db.lookup).not.toHaveBeenCalled()
    expect((await post('forgot',{email})).status).toBe(202)
    expect(mail).not.toHaveBeenCalled()
  })
  it('mails only a fragment token to the account address, and rejects a reused reset', async () => {
    db.startReset.mockResolvedValue(email)
    const res=await post('forgot',{email}); expect(res.status).toBe(202); expect(mail).not.toHaveBeenCalled()
    await Promise.all(queue.map(f=>f()))
    const [recipient,link]=mail.mock.calls[0]
    expect(recipient).toBe(email); const raw=new URLSearchParams(new URL(link).hash.slice(1)).get('reset')!
    expect(db.startReset).toHaveBeenCalledWith(email,tokenDigest(raw))
    db.canReset.mockResolvedValue(true); db.finishReset.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect((await post('reset',{token:raw,password})).status).toBe(204)
    expect((await post('reset',{token:raw,password})).status).toBe(400)
  })
})
