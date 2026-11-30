import { expect, it } from 'vitest'
import { hashPassword, verifyPassword, newToken, tokenDigest, validToken } from './crypto'
import { trustedOrigin, cookieName, sessionToken } from './policy'

it('uses the existing fixed PHC with distinct salts and verifies on the server', async () => {
  const p = 'Aa1! a unique synthetic passphrase'
  const a = await hashPassword(p)
  const b = await hashPassword(p)
  expect(a).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/)
  expect(b).not.toBe(a)
  expect(await verifyPassword(a, p)).toBe(true)
  expect(await verifyPassword(a, p + 'x')).toBe(false)
  expect(await verifyPassword('bad-hash', p)).toBe(false)
})
it('issues opaque random tokens and stores a different SHA-256 digest', () => {
  const a = newToken()
  expect(validToken(a)).toBe(true)
  expect(newToken()).not.toBe(a)
  expect(tokenDigest(a)).toMatch(/^[0-9a-f]{64}$/)
  expect(validToken('short')).toBe(false)
})
it('permits exactly the configured web origin', () => {
  const origin = 'https://crm.example.test'
  const req = (value?: string) => new Request('https://api.example.test/api/me', { method: 'POST', headers: value ? {origin: value} : {} })
  expect(trustedOrigin(req(origin), origin)).toBe(true)
  expect(trustedOrigin(req(origin+'.bad'), origin)).toBe(false)
  expect(trustedOrigin(req(), origin)).toBe(false)
  expect(cookieName(true)).toBe('__Host-crm-session')
  const token = newToken()
  expect(sessionToken('other=x; __Host-crm-session='+token,true)).toBe(token)
  expect(sessionToken('__Host-crm-session='+token+'; __Host-crm-session='+newToken(),true)).toBeNull()
})
