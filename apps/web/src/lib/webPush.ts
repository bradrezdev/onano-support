import { api, apiFetch } from '@/lib/api'

const SW = '/sw-push.js'
const OWNER_KEY = 'onano.webPush.owner'

export function supportsWebPush() {
  return typeof window !== 'undefined' && window.isSecureContext === true &&
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export function needsHomeScreen() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (/MacIntel/.test(navigator.platform) && navigator.maxTouchPoints > 1)
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  return ios && !standalone
}

export function decodeVapidKey(value: string): ArrayBuffer {
  const encoded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error('La clave de notificaciones no es válida.')
  return bytes.buffer
}

export function localPushOwner(): string | null {
  try { return localStorage.getItem(OWNER_KEY) } catch { return null }
}

function saveLocalOwner(userId?: string) {
  try {
    if (userId) localStorage.setItem(OWNER_KEY, userId)
    else localStorage.removeItem(OWNER_KEY)
  } catch { /* The current tab can still subscribe if storage is blocked. */ }
}

export async function getPushRegistration(): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.register(SW, { scope: '/' })
  if (reg.active) return reg
  // A broken worker should not leave the settings button disabled indefinitely.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('No se pudo preparar este dispositivo para recibir avisos.')), 8000)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function currentPushSubscription() {
  if (!supportsWebPush()) return null
  const registration = await navigator.serviceWorker.getRegistration('/')
  return (await registration?.pushManager.getSubscription()) ?? null
}

export async function registerDevice(subscription: PushSubscription, userId: string) {
  const { endpoint, keys } = subscription.toJSON()
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('El navegador no pudo generar la suscripción.')
  await api.post('/api/push/subscriptions', { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } })
  saveLocalOwner(userId)
}

export async function disablePushOnCurrentBrowser(userId?: string, localOnly = false) {
  if (userId && localPushOwner() && localPushOwner() !== userId) return
  const sub = await currentPushSubscription()
  if (!sub) {
    saveLocalOwner()
    return
  }
  // A local unsubscribe is still needed if the connection to the API is down.
  // The expired endpoint then gets pruned by the delivery worker.
  const [server, local] = await Promise.allSettled([
    localOnly ? Promise.reject(new Error('owner_mismatch')) : apiFetch('/api/push/subscriptions', {
      method: 'DELETE', json: { endpoint: sub.endpoint }, signal: AbortSignal.timeout(4000),
    }),
    sub.unsubscribe(),
  ])
  if (server.status === 'rejected' && (local.status === 'rejected' || !local.value)) {
    throw new Error('No se pudieron desactivar los avisos en este dispositivo.')
  }
  saveLocalOwner()
}
