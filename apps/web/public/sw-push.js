/* Push only: do not cache navigation, private API responses, or credentials. */
const fallbackPath = '/inbox'
const conversationPath = /^\/inbox\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function safePath(path) {
  return typeof path === 'string' && conversationPath.test(path) ? path : fallbackPath
}

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data?.json() ?? {} } catch { /* Safari still needs a visible notification. */ }
  const url = safePath(data?.url)
  const test = data?.tag === 'onano-push-test'
  event.waitUntil(self.registration.showNotification('ONANO Soporte', {
    body: test ? 'Esta es una notificación de prueba.' : 'Tienes un mensaje nuevo.',
    icon: '/onano-support-v2-192.png',
    tag: test ? 'onano-push-test' : `onano-push-${url}`,
    data: { url },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(safePath(event.notification.data?.url), self.location.origin).href
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find((client) => client.url === url)
    if (existing) return existing.focus()
    return self.clients.openWindow(url)
  })())
})
