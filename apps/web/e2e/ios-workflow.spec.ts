import { expect, test, type Page } from '@playwright/test'

const key = Buffer.from([4, ...Array(64).fill(0)]).toString('base64url')

async function mockProfile(page: Page, role: 'soporte' | 'supervisor' | 'admin' = 'soporte') {
  const requests: string[] = []
  let signedOut = false
  const permissions = ['conversation.read', 'ticket.read', 'ticket.create', 'contact.read',
    ...(role !== 'soporte' ? ['conversation.reassign'] : []),
    ...(role === 'admin' ? ['admin.viewAccounts', 'admin.manageRoles', 'admin.viewAudit', 'category.create', 'theme.create'] : []),
  ]
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const req = route.request(); const path = new URL(req.url()).pathname
    requests.push(req.method() + ' ' + path)
    if (path === '/api/identity/logout') { signedOut = true; return route.fulfill({ status: 204 }) }
    if (path === '/api/me' && signedOut) return route.fulfill({ status: 401, json: {} })
    const empty = { count: 0, rows: [] }
    const data = path === '/api/me'
      ? { id: 'synthetic-agent', display_name: 'Agente de prueba', email: 'agente@example.test', role, role_key: role, permissions }
      : path === '/api/conversations/unread' ? { has_unread: false }
      : path === '/api/push/config' ? { publicKey: key }
      : path === '/api/dashboard' ? { mine: empty, overdue: empty, unassigned: empty, unread: empty }
      : path === '/api/supervision' ? { queue: [], escalations: [], workload: [], active: [] }
      : []
    return route.fulfill({ json: { data } })
  })
  return requests
}

test('móvil: perfil directo, notificaciones con interruptor real y cierre de sesión', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const requests = await mockProfile(page)
  await page.addInitScript(() => {
    // No real PushSubscription or third-party push request in this test.
    let subscription: Record<string, unknown> | null = null
    const fake = {
      endpoint: 'https://push.example.test/synthetic',
      toJSON: () => ({ endpoint: 'https://push.example.test/synthetic', keys: { auth: 'synthetic', p256dh: 'synthetic' } }),
      unsubscribe: async () => { subscription = null; return true },
    }
    Object.defineProperty(window, 'Notification', { value: { permission: 'granted' }, configurable: true })
    Object.defineProperty(window, 'PushManager', { value: class {}, configurable: true })
    const registration = { active: {}, pushManager: { getSubscription: async () => subscription, subscribe: async () => { subscription = fake; return fake } } }
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => registration, getRegistration: async () => registration }, configurable: true })
  })
  await page.goto('/')
  const navigation = page.getByRole('navigation', { name: 'Navegación móvil' })
  await expect(navigation.getByRole('link', { name: 'Inicio' })).toBeVisible()
  await expect(page.locator('[data-desktop-topbar]')).toBeHidden()
  await navigation.getByRole('link', { name: 'Mi perfil' }).click()
  await expect(page.getByRole('heading', { name: 'Mi perfil' })).toBeVisible()
  await expect(page.getByLabel('Nombre', { exact: true })).toHaveCSS('border-radius', '34px')
  const toggle = page.getByRole('switch', { name: 'Notificaciones de mensajes' })
  const probe = page.getByRole('button', { name: 'Probar notificación' })
  await expect(toggle).toBeEnabled()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(toggle).toHaveCSS('background-color', 'rgb(185, 185, 191)')
  await expect(probe).toBeDisabled()
  const desc = page.getByText('Recibe avisos de mensajes nuevos en este dispositivo, aun cuando no tengas el CRM abierto.')
  await expect(desc).toBeVisible()
  await expect(desc.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," ios-settings-group ")]')).toHaveCount(0)
  expect(requests).not.toContain('POST /api/push/subscriptions')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(toggle).toHaveCSS('background-color', 'rgb(40, 167, 69)')
  await expect(probe).toBeEnabled()
  expect(requests).toContain('POST /api/push/subscriptions')
  await probe.click()
  await expect.poll(() => requests.includes('POST /api/push/test')).toBe(true)
  await expect(toggle).toBeEnabled()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(requests).toContain('DELETE /api/push/subscriptions')
  await expect(probe).toBeDisabled()
  await page.getByRole('button', { name: 'Cerrar sesión' }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(requests).toContain('POST /api/identity/logout')
})

for (const role of ['supervisor','admin'] as const) {
  test(`inicio adecuado a ${role} sin perder sus pendientes`, async ({ page }) => {
    await mockProfile(page, role)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: role === 'supervisor' ? 'Supervisión' : 'Administración', exact: true })).toBeVisible()
    const nav = page.getByRole('navigation', { name: 'Navegación principal' })
    await expect(nav.getByRole('link', { name: 'Mis pendientes' })).toHaveAttribute('href', '/pendientes')
    if (role === 'admin') {
      await expect(page.getByRole('heading', { name: 'Equipo y operación' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Configuración de incidencias' })).toBeVisible()
    } else {
      await expect(page.getByText('Sin solicitudes pendientes.')).toBeVisible()
    }
    await nav.getByRole('link', { name: 'Mis pendientes' }).click()
    await expect(page.getByRole('heading', { name: 'Pendientes', exact: true })).toBeVisible()
  })
}
