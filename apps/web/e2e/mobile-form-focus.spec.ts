import { expect, test } from '@playwright/test'

test.describe('Tamaño de los campos en pantallas táctiles', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('permite tocar correo y contraseña sin usar campos pequeños ni bloquear el zoom manual', async ({ page }) => {
    await page.route((url) => url.pathname.startsWith('/api/'), (route) =>
      route.fulfill(route.request().url().endsWith('/api/me') ? { status: 401, json: {} } : { json: { data: [] } }),
    )
    await page.goto('/login')
    for (const label of ['Correo', 'Contraseña']) {
      const field = page.getByLabel(label, { exact: true })
      await expect(field).toHaveCSS('font-size', '16px')
      await expect(field).not.toBeFocused()
      await field.tap()
      await expect(field).toBeFocused()
      if (label === 'Correo') await field.fill('synthetic@example.test')
    }
    await expect(page.locator('meta[name="viewport"]')).not.toHaveAttribute('content', /user-scalable|maximum-scale/)
    await page.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).click()
    await expect(page.getByLabel('Correo', { exact: true })).toHaveCSS('font-size', '16px')
  })

  test('aplica el mismo tamaño a búsquedas, selectores y editores en incidencias', async ({ page }) => {
    await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
      const path = new URL(route.request().url()).pathname
      const data = path === '/api/me'
        ? { id: 'agent', display_name: 'Agente de prueba', role: 'admin', role_key: 'admin', permissions: ['ticket.create', 'ticket.assign'] }
        : path === '/api/contacts' ? [{ id: 'contact', name: 'Cliente de prueba', whatsapp_number: '+520000000000' }]
          : []
      return route.fulfill({ json: { data } })
    })
    await page.goto('/incidencias/nueva')
    await expect(page.getByRole('heading', { name: 'Nueva incidencia' })).toBeVisible()
    await expect(page.getByLabel('Título', { exact: true })).toHaveCSS('font-size', '16px')
    await expect(page.getByRole('searchbox')).toHaveCSS('font-size', '16px')
    await expect(page.getByLabel('Asignar a')).toHaveCSS('font-size', '16px')
    await expect(page.getByRole('textbox', { name: 'Descripción', exact: true })).toHaveCSS('font-size', '16px')
  })
})
