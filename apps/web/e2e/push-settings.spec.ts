import { expect, test, type Page } from '@playwright/test'

async function mockAccount(page: Page) {
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname
    const data = path === '/api/me'
      ? { id: 'account', display_name: 'Cuenta de prueba', email: 'cuenta@example.test', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read'] }
      : path === '/api/push/config' ? { publicKey: null } : []
    return route.fulfill({ json: { data } })
  })
}

test('la app entrega el manifiesto y el worker en el mismo origen', async ({ page, request }) => {
  await mockAccount(page)
  await page.goto('/profile')
  await expect(page.getByRole('heading', { name: 'Notificaciones' })).toBeVisible()
  await expect(page.locator('link[rel=manifest]')).toHaveAttribute('href', '/manifest.webmanifest')
  const manifest = await request.get('/manifest.webmanifest')
  expect(manifest.ok()).toBe(true)
  const manifestData = await manifest.json()
  expect(manifestData).toMatchObject({ id: '/', display: 'standalone', scope: '/' })
  for (const size of [192, 512]) {
    const icon = manifestData.icons.find((entry: { sizes: string }) => entry.sizes === `${size}x${size}`)
    expect(icon).toMatchObject({ src: `/onano-support-v2-${size}.png`, type: 'image/png', purpose: 'any maskable' })
  }
  await expect(page.locator('link[rel=apple-touch-icon]')).toHaveAttribute('href', '/onano-support-v2-180.png')
  await expect(page.locator('link[rel=icon][type="image/svg+xml"]')).toHaveAttribute('href', '/favicon.svg?v=2')
  for (const size of [180, 192, 512]) {
    const iconResponse = await request.get(`/onano-support-v2-${size}.png`)
    expect(iconResponse.ok()).toBe(true)
    expect(iconResponse.headers()['content-type']).toMatch(/image\/png/)
    const bytes = await iconResponse.body()
    expect(bytes.readUInt32BE(16)).toBe(size)
    expect(bytes.readUInt32BE(20)).toBe(size)
  }
  const worker = await request.get('/sw-push.js')
  expect(worker.ok()).toBe(true)
  expect(worker.headers()['content-type']).toMatch(/javascript/)
  expect(await worker.text()).toContain("addEventListener('push'")
  expect(await worker.text()).toContain('/onano-support-v2-192.png')
})

test('iPhone sin instalar indica cómo agregar la web y no pide permiso', async ({ page }) => {
  await mockAccount(page)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)' })
    Object.defineProperty(navigator, 'standalone', { value: false })
  })
  await page.goto('/profile')
  await expect(page.getByText('Compartir → Agregar a pantalla de inicio')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Notificaciones de mensajes' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Probar notificación' })).toBeDisabled()
})
