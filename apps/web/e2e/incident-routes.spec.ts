import { test, expect } from '@playwright/test'

const id = '82222222-2222-4222-8222-222222222222'
const name = 'Revisar envío de prueba'
const caseData = {
  id,
  name,
  status: 'open',
  priority: 'normal',
  description: { type: 'doc', content: [] },
  description_plain: '',
  contact_id: 'client',
  category_id: 'category',
  assigned_to: null,
  theme_id: null,
  flow_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  closed_at: null,
}

test('old incident links preserve the destination, filters and hash after signing in', async ({ page }) => {
  let signedIn = false
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/identity/login') {
      signedIn = true
      return route.fulfill({ json: { data: {} } })
    }
    if (pathname === '/api/me') {
      if (!signedIn) return route.fulfill({ status: 401, json: { message: 'No autenticado' } })
      return route.fulfill({
        json: {
          data: {
            id: 'admin',
            email: 'admin@example.test',
            display_name: 'Admin de prueba',
            role: 'admin',
            role_key: 'admin',
            permissions: ['ticket.read', 'ticket.create', 'ticket.delete', 'theme.create'],
          },
        },
      })
    }
    if (pathname === '/api/tickets') return route.fulfill({ json: { data: [caseData] } })
    if (pathname === `/api/tickets/${id}`) return route.fulfill({ json: { data: caseData } })
    if (pathname === `/api/tickets/${id}/context`) return route.fulfill({ json: { data: {} } })
    return route.fulfill({ json: { data: [] } })
  })

  await page.goto('/tickets?overdue=1#lista')
  await page.getByLabel('Correo', { exact: true }).fill('admin@example.test')
  await page.getByLabel('Contraseña', { exact: true }).fill('synthetic-test-password')
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/incidencias\?overdue=1#lista$/)
  await expect(page.getByText('Vencidas', { exact: true })).toBeVisible()

  const incidentLink = page.getByRole('link', { name, exact: true })
  await expect(incidentLink).toHaveAttribute('href', `/incidencias/${id}`)
  await incidentLink.click()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()

  await page.goto(`/tickets/${id}#detalle`)
  await expect(page).toHaveURL(new RegExp(`/incidencias/${id}#detalle$`))
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()

  await page.goto('/tickets/new?contact_id=client')
  await expect(page).toHaveURL(/\/incidencias\/nueva\?contact_id=client$/)
  await expect(page.getByRole('heading', { name: 'Nueva incidencia' })).toBeVisible()

  await page.goto('/pipeline?overdue=1#lista')
  await expect(page).toHaveURL(/\/incidencias\?overdue=1#lista$/)
  await expect(page.getByRole('heading', { name: 'Incidencias', exact: true })).toBeVisible()
  const mainNavigation = page.getByRole('navigation', { name: 'Navegación principal' })
  await expect(mainNavigation.getByRole('link', { name: 'Flujos de trabajo' })).toHaveCount(0)
  await expect(mainNavigation.getByRole('link', { name: 'Proyectos', exact: true })).toHaveAttribute('href', '/themes')

  await page.setViewportSize({ width: 390, height: 844 })
  const mobileNavigation = page.getByRole('navigation', { name: 'Navegación móvil' })
  await mobileNavigation.getByText('Más', { exact: true }).click()
  await expect(mobileNavigation.getByRole('link', { name: 'Flujos de trabajo' })).toHaveCount(0)
  await expect(mobileNavigation.getByRole('link', { name: 'Proyectos', exact: true })).toHaveAttribute('href', '/themes')

  await page.goto('/tickets/trash')
  await expect(page).toHaveURL(/\/incidencias\/papelera$/)
  await expect(page.getByRole('heading', { name: 'Papelera' })).toBeVisible()
})
