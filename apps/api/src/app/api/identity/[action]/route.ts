import { after } from 'next/server'
import { z } from 'zod'
import { dummyHash, hashPassword, HashBusy, newToken, passwordAllowed, tokenDigest, validToken, verifyPassword } from '@/services/private-auth/crypto'
import { sessionCookie, sessionToken, trustedOrigin, webOrigin } from '@/services/private-auth/policy'
import * as db from '@/services/private-auth/repository'
import { deliver, mailConfigured } from '@/services/private-auth/mail'

const email = z.string().trim().max(254).email().transform(e=>e.toLowerCase())
const password = z.string().min(1).max(200)
const login = z.strictObject({ email,password })
const reset = z.strictObject({ token:z.string().refine(validToken),password:password.refine(passwordAllowed) })
function reply(status: number, code?: string, cookie?: string) {
  const headers = new Headers({'Cache-Control':'no-store'})
  if (cookie) headers.set('Set-Cookie', cookie)
  return code ? Response.json({code}, {status,headers}) : new Response(null,{status,headers})
}
async function readBody(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return null
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let size = 0, text = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.length
      if (size > 4096) { await reader.cancel(); return null }
      text += decoder.decode(chunk.value,{stream:true})
    }
    return JSON.parse(text + decoder.decode()) as unknown
  } catch { return null }
}
export async function POST(request: Request, context: {params:Promise<{action:string}>}) {
  try {
    const origin = webOrigin()
    if (!trustedOrigin(request,origin)) return reply(403,'origin_rejected')
    const secure = origin.startsWith('https:')
    const {action} = await context.params
    const body = await readBody(request)
    if (body === null) return reply(400,'invalid_request')
    if (action === 'login') {
      const input = login.safeParse(body)
      if (!input.success) return reply(400,'invalid_request')
      const {email,password} = input.data
      if (!await db.allow('login',email)) return reply(429,'try_later')
      const user = await db.lookup(email)
      const matches = await verifyPassword(user?.password_hash ?? dummyHash,password)
      if (!user || !matches) return reply(401,'invalid_credentials')
      const token = newToken()
      if (!await db.openSession(user.id,user.version,tokenDigest(token))) return reply(401,'invalid_credentials')
      return reply(204,undefined,sessionCookie(token,secure))
    }
    if (action === 'logout') {
      const token = sessionToken(request.headers.get('cookie'),secure)
      if (token) await db.closeSession(tokenDigest(token))
      return reply(204,undefined,sessionCookie('',secure))
    }
    if (action === 'forgot') {
      const input = z.strictObject({email}).safeParse(body)
      if (!input.success) return reply(400,'invalid_request')
      if (await db.allow('forgot',input.data.email) && mailConfigured()) {
        // Respond before account lookup and SMTP: timing and response reveal neither.
        after(async () => {
          try {
            const token = newToken()
            const recipient = await db.startReset(input.data.email,tokenDigest(token))
            if (recipient) await deliver(recipient,origin+'/recuperar-clave#reset='+token)
          } catch { console.warn('[private-auth] recovery delivery failed') }
        })
      }
      return reply(202,'request_received')
    }
    if (action === 'reset') {
      const input = reset.safeParse(body)
      if (!input.success) return reply(400,'invalid_request')
      const digest = tokenDigest(input.data.token)
      if (!await db.allow('reset',digest)) return reply(429,'try_later')
      if (!await db.canReset(digest) || !await db.finishReset(digest,await hashPassword(input.data.password))) return reply(400,'invalid_link')
      return reply(204,undefined,sessionCookie('',secure))
    }
    return reply(404,'not_found')
  } catch (error) {
    if (error instanceof HashBusy) return reply(429,'try_later')
    console.warn('[private-auth] identity service unavailable')
    return reply(503,'unavailable')
  }
}
