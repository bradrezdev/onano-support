import { expect, test } from '@playwright/test'

test('login Apollo: progressive reveal, 16px on phone, error toast and retry without signup', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let loginAttempts = 0
  // Match HTTP API paths only: Vite serves the shared password policy from
  // /@fs/.../apps/api/src/..., which is a JavaScript module, not an endpoint.
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/identity/login') {
      loginAttempts++
      return route.fulfill({ status: 401, json: { code: 'invalid_credentials' } })
    }
    return route.fulfill({ status: 401, json: { code: 'unauthorized' } })
  })
  await page.goto('/login')
  const email = page.getByLabel('Correo', { exact: true })
  await expect(email).toHaveCSS('font-size', '16px')
  await expect(page.getByRole('img', { name: 'ONANO Global' })).toBeVisible()
  await expect.poll(() => page.getByRole('img', { name: 'ONANO Global' }).evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  await expect(page.locator('.apollo-password-reveal')).toHaveAttribute('aria-hidden', 'true')
  await expect(email).toHaveCSS('border-bottom-left-radius', '34px')
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await expect(page.getByText('Ingresa un correo electrónico válido.')).toBeVisible()
  expect(loginAttempts).toBe(0)
  await email.fill('agente@example.test')
  const password = page.getByLabel('Contraseña', { exact: true })
  await expect(page.locator('.apollo-password-reveal')).toHaveAttribute('aria-hidden', 'false')
  await expect(email).toHaveCSS('border-bottom-left-radius', '0px')
  await expect(password).toHaveCSS('font-size', '16px')
  await password.fill('synthetic-invalid-password')
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  const toast = page.locator('.apollo-toast[data-tone="error"]')
  await expect(toast).toContainText('No se pudo iniciar sesión')
  await expect(toast).toHaveCSS('border-radius', '34px')
  expect(loginAttempts).toBe(1)
  await expect(email).toHaveValue('agente@example.test')
  await expect(password).toHaveValue('synthetic-invalid-password')
  await expect(page.getByRole('link', { name: /crear cuenta|registr/i })).toHaveCount(0)
  await page.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).click()
  await expect(page).toHaveURL(/\/recuperar-clave$/)
  await expect(page.getByRole('heading', { name: 'Recuperar contraseña' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enviar enlace' })).toHaveCSS('background-color', 'rgb(6, 42, 99)')
})

test('successful login toast survives redirect and shared style excludes inbox', async ({ page }) => {
  let loggedIn = false
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/identity/login') {
      loggedIn = true
      return route.fulfill({ status: 204 })
    }
    if (path === '/api/me') {
      return loggedIn ? route.fulfill({ json: { data: { id: 'synthetic-agent', email: 'agente@example.test', display_name: 'Agente', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read'] } } }) : route.fulfill({ status: 401, json: { code: 'unauthorized' } })
    }
    if (path === '/api/dashboard') return route.fulfill({ json: { data: { mine: { count: 0, rows: [] }, overdue: { count: 0, rows: [] }, unassigned: { count: 0, rows: [] }, unread: { count: 0, rows: [] } } } })
    if (path === '/api/conversations/unread') return route.fulfill({ json: { data: { has_unread: false } } })
    return route.fulfill({ json: { data: [] } })
  })
  await page.goto('/login')
  await page.getByLabel('Correo', { exact: true }).fill('agente@example.test')
  await page.getByLabel('Contraseña', { exact: true }).fill('synthetic-password')
  await page.getByRole('button', { name: 'Entrar', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Pendientes' })).toBeVisible()
  await expect(page.locator('.apollo-toast[data-tone="success"]')).toContainText('Inicio de sesión exitoso')
  await expect(page.locator('.app-shell')).toHaveAttribute('data-appearance', 'apollo')
  await expect(page.locator('.app-shell main')).toHaveCSS('background-color', 'rgb(242, 242, 247)')
  await page.locator('nav[aria-label="Navegación principal"]').getByRole('link', { name: 'Conversaciones' }).click()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-appearance', 'chat')
})
