import { randomBytes } from 'node:crypto'
import webPush from 'web-push'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserPushPayload, getPushConfig, isPushEndpoint, messageNotification, pushSubscriptionSchema, sendPush, testNotification } from './web-push'

const keys = webPush.generateVAPIDKeys()
const fakeEnv = {
  WEB_PUSH_VAPID_PUBLIC_KEY: keys.publicKey,
  WEB_PUSH_VAPID_PRIVATE_KEY: keys.privateKey,
  WEB_PUSH_SUBJECT: 'mailto:soporte@example.test',
}
const recipient = {
  id: 'test',
  endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic-test-token',
  p256dh: webPush.generateVAPIDKeys().publicKey,
  auth: randomBytes(16).toString('base64url'),
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Web Push subscriptions', () => {
  it.each([
    recipient.endpoint,
    'https://fcm.googleapis.com/wp/test-token',
    'https://web.push.apple.com/test-token',
    'https://testing.push.apple.com/test-token',
    'https://updates.push.services.mozilla.com/wpush/v2/test-token',
    'https://wns2-test.notify.windows.com/w/?token=test-token',
  ])('allows the standard browser provider %s', (value) => {
    expect(isPushEndpoint(value)).toBe(true)
  })

  it.each([
    'http://fcm.googleapis.com/fcm/send/token',
    'https://fcm.googleapis.com.evil.example/fcm/send/token',
    'https://fcm.googleapis.com:8443/fcm/send/token',
    'https://fcm.googleapis.com@evil.example/fcm/send/token',
    'https://evil.example@web.push.apple.com/token',
    'https://evil.example/?probe=web.push.apple.com',
    'https://127.0.0.1/',
    'https://fcm.googleapis.com//wpush/token',
    'https://cdn.fcm.googleapis.com/fcm/send/token',
    'https://updates.push.services.mozilla.com/wpush/v2/token#fragment',
    'https://wns2-test.notify.windows.com/management',
  ])('rejects untrusted push destinations %s', (value) => {
    expect(isPushEndpoint(value)).toBe(false)
  })

  it('requires canonical auth and a valid uncompressed P-256 point', () => {
    const request = { endpoint: recipient.endpoint, keys: { p256dh: recipient.p256dh, auth: recipient.auth } }
    expect(pushSubscriptionSchema.safeParse(request).success).toBe(true)
    expect(pushSubscriptionSchema.safeParse({ ...request, keys: { ...request.keys, auth: '1'.repeat(22) } }).success).toBe(false)
    expect(pushSubscriptionSchema.safeParse({
      ...request,
      keys: { ...request.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') },
    }).success).toBe(false)
  })

  it('enables only a matching VAPID key pair and a valid subject', () => {
    expect(getPushConfig(fakeEnv)?.publicKey).toBe(keys.publicKey)
    expect(getPushConfig({})).toBeNull()
    expect(getPushConfig({ ...fakeEnv, WEB_PUSH_SUBJECT: 'https://localhost' })).toBeNull()
    expect(getPushConfig({ ...fakeEnv, WEB_PUSH_VAPID_PRIVATE_KEY: webPush.generateVAPIDKeys().privateKey })).toBeNull()
  })
})

describe('Web Push delivery', () => {
  it('sends encrypted payloads with TTL, an abort signal and without following redirects', async () => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', request)
    const config = getPushConfig(fakeEnv)!
    expect(await sendPush(config, recipient, testNotification)).toBe('sent')
    expect(request).toHaveBeenCalledOnce()
    const [target, options] = request.mock.calls[0]
    expect(target).toBe(recipient.endpoint)
    expect(options).toMatchObject({ method: 'POST', redirect: 'manual' })
    const headers = new Headers(options.headers)
    expect(headers.get('content-encoding')).toBe('aes128gcm')
    expect(headers.get('ttl')).toBe('300')
    expect(headers.get('authorization')).toContain('vapid ')
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(Buffer.from(options.body).includes('notificación')).toBe(false)
    expect(testNotification.tag).toBe('onano-push-test')
  })

  it.each([
    [302, 'rejected'], [400, 'rejected'], [403, 'rejected'], [404, 'expired'],
    [410, 'expired'], [408, 'retry'], [429, 'retry'], [503, 'retry'],
  ])('classifies provider status %d as %s', async (status, decision) => {
    const request = vi.fn().mockResolvedValue(new Response(null, {
      status, headers: { location: 'https://evil.example/' },
    }))
    vi.stubGlobal('fetch', request)
    expect(await sendPush(getPushConfig(fakeEnv)!, recipient, testNotification)).toBe(decision)
    expect(request).toHaveBeenCalledOnce()
  })

  it('does not fetch invalid stored endpoints and retries on network errors', async () => {
    const request = vi.fn().mockRejectedValue(new TypeError('network error'))
    vi.stubGlobal('fetch', request)
    expect(await sendPush(getPushConfig(fakeEnv)!, { ...recipient, endpoint: 'https://evil.example/' }, testNotification)).toBe('expired')
    expect(request).not.toHaveBeenCalled()
    expect(await sendPush(getPushConfig(fakeEnv)!, recipient, testNotification)).toBe('retry')
  })

  it('uses only an opaque route and generic copy', () => {
    const conversation = '12345678-0000-4000-b100-000000000001'
    expect(messageNotification(conversation)).toEqual({
      title: 'ONANO Soporte',
      body: 'Tienes un nuevo mensaje de WhatsApp.',
      url: `/inbox/${conversation}`,
      tag: `onano-inbox-${conversation}`,
    })
  })
})

describe('Declarative Web Push', () => {
  const origin = 'https://crm.example.test'
  const id = '12345678-0000-4000-b100-000000000001'

  it('includes an Apple-compatible visible fallback and keeps legacy worker fields', () => {
    const legacy = messageNotification(id)
    expect(browserPushPayload(legacy, origin)).toEqual({
      ...legacy,
      web_push: 8030,
      notification: {
        title: 'ONANO Soporte',
        body: 'Tienes un mensaje nuevo.',
        lang: 'es',
        navigate: origin + '/inbox/' + id,
        tag: 'onano-push-/inbox/' + id,
      },
    })
  })

  it('keeps the test distinguishable and never uses an external push link', () => {
    const result = browserPushPayload({ ...testNotification, url: 'https://other.example.test/' }, origin)
    expect(result).toMatchObject({
      web_push: 8030,
      notification: {
        body: 'Esta es una notificación de prueba.',
        navigate: origin + '/inbox',
        tag: 'onano-push-test',
      },
    })
  })

  it('continues using the legacy worker format without a trusted app origin', () => {
    expect(browserPushPayload(testNotification, 'https://crm.example.test/not-an-origin')).toEqual(testNotification)
  })
})
