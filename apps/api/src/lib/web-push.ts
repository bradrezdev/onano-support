import { createECDH, ECDH } from 'node:crypto'
import webPush from 'web-push'
import { z } from 'zod'

// Provider-controlled hosts only. Do not allow arbitrary subdomains of
// googleapis.com, apple.com, mozilla.com, or microsoft.com.
export function isPushEndpoint(value: string) {
  if (!/^https:\/\/[a-zA-Z0-9.-]+\//.test(value) || /[\s\\#]/.test(value)) return false
  try {
    const url = new URL(value)
    if (url.username || url.password || url.port || url.pathname === '/') return false
    if (url.hostname === 'fcm.googleapis.com') return /^\/(?:fcm\/send|wp)\/.+/.test(url.pathname)
    if (['updates.push.services.mozilla.com', 'push.services.mozilla.com'].includes(url.hostname)) {
      return /^\/wpush\/v\d+\/.+/.test(url.pathname)
    }
    if (/^(?:[a-z0-9-]+\.)+push\.apple\.com$/.test(url.hostname)) return true
    return /^(?:[a-z0-9-]+\.)?notify\.windows\.com$/.test(url.hostname) && url.pathname.startsWith('/w/') && (url.pathname.length > 3 || url.search.length > 1)
  } catch {
    return false
  }
}

function decodeKey(value: string, length: number) {
  const buf = Buffer.from(value, 'base64url')
  return buf.length === length && buf.toString('base64url') === value ? buf : null
}

function publicKey(value: string) {
  const bytes = decodeKey(value, 65)
  if (!bytes || bytes[0] !== 4) return false
  try {
    ECDH.convertKey(bytes, 'prime256v1')
    return true
  } catch {
    return false
  }
}

export const pushEndpointSchema = z.object({
  endpoint: z.string().max(2048).refine(isPushEndpoint, 'Servicio push no compatible'),
})
export const pushSubscriptionSchema = pushEndpointSchema.extend({
  keys: z.object({
    p256dh: z.string().length(87).refine(publicKey, 'Clave pública push inválida'),
    auth: z.string().length(22).refine((value) => !!decodeKey(value, 16), 'Clave de autenticación push inválida'),
  }),
})

export function getPushConfig(env: Record<string, string | undefined> = process.env) {
  const { WEB_PUSH_VAPID_PUBLIC_KEY: pub, WEB_PUSH_VAPID_PRIVATE_KEY: priv, WEB_PUSH_SUBJECT: subject } = env
  if (!pub || !priv || !subject || !publicKey(pub)) return null
  const secret = decodeKey(priv, 32)
  if (!secret) return null
  try {
    const ecdh = createECDH('prime256v1')
    ecdh.setPrivateKey(secret)
    if (ecdh.getPublicKey().toString('base64url') !== pub) return null
    const contact = new URL(subject)
    const email = /^mailto:[^@\s]+@[^@\s]+$/.test(subject)
    if (!email && !(contact.protocol === 'https:' && !contact.username && !contact.password &&
      contact.hostname !== 'localhost' && contact.hostname.includes('.'))) return null
    return { publicKey: pub, privateKey: priv, subject }
  } catch {
    return null
  }
}

export type PushConfig = NonNullable<ReturnType<typeof getPushConfig>>
export type PushRecipient = { id: string; endpoint: string; p256dh: string; auth: string }

export function messageNotification(conversationId: string) {
  return {
    title: 'ONANO Soporte',
    body: 'Tienes un nuevo mensaje de WhatsApp.',
    url: `/inbox/${conversationId}`,
    tag: `onano-inbox-${conversationId}`,
  }
}

export const testNotification = {
  title: 'ONANO Soporte',
  body: 'Esta es una notificación de prueba.',
  url: '/inbox',
  tag: 'onano-push-test',
}

export async function sendPush(config: PushConfig, recipient: PushRecipient, payload: ReturnType<typeof messageNotification>) {
  const sub = pushSubscriptionSchema.safeParse({
    endpoint: recipient.endpoint,
    keys: { p256dh: recipient.p256dh, auth: recipient.auth },
  })
  if (!sub.success) return 'expired'
  try {
    const details = webPush.generateRequestDetails(sub.data, JSON.stringify(payload), {
      TTL: 300,
      urgency: 'high',
      vapidDetails: config,
    })
    const response = await fetch(details.endpoint, {
      method: 'POST',
      headers: details.headers,
      body: details.body ? new Uint8Array(details.body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(4500),
    })
    // The status is sufficient. Never log or read provider bodies.
    void response.body?.cancel().catch(() => undefined)
    if (response.ok) return 'sent'
    if (response.status === 404 || response.status === 410) return 'expired'
    if (response.status === 408 || response.status === 429 || response.status >= 500) return 'retry'
    return 'rejected'
  } catch {
    return 'retry'
  }
}
