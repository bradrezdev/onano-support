import { expect, test } from '@playwright/test'

const roles = [
  { key: 'soporte', heading: 'Pendientes', permissions: ['ticket.read', 'conversation.read'] },
  { key: 'supervisor', heading: 'Supervisión', permissions: ['ticket.read', 'conversation.read', 'conversation.reassign'] },
  { key: 'admin', heading: 'Administración', permissions: ['ticket.read', 'admin.viewAccounts', 'admin.manageRoles', 'conversation.reassign'] },
] as const

for (const { key, heading, permissions } of roles) {
  test(`/ muestra el inicio de ${key} sin mezclar módulos`, async ({ page }) => {
    const requests: string[] = []
    await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
      const { pathname } = new URL(route.request().url())
      requests.push(pathname)
      const responses: Record<string, unknown> = {
        '/api/me': { id: 'test-account', email: 'cuenta@example.test', role: key, role_key: key, permissions },
        '/api/dashboard': {
          mine: { count: 1, rows: [{ id: 'case', name: 'Revisar solicitud', status: 'in_progress', updated_at: '2026-01-02T17:00:00Z' }] },
          overdue: { count: 0, rows: [] },
          unread: { count: 0, rows: [] },
        },
        '/api/supervision': { queue: [], escalations: [], workload: [] },
        '/api/admin/overview': { supervisors: 2, support: 5 },
      }
      return route.fulfill({ json: { data: responses[pathname] ?? [] } })
    })

    await page.setViewportSize({ width: key === 'supervisor' ? 390 : 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()

    if (key === 'soporte') {
      await expect(page.getByRole('link', { name: /Revisar solicitud/ })).toHaveAttribute('href', '/incidencias/case')
      expect(requests).not.toContain('/api/supervision')
      expect(requests).not.toContain('/api/admin/overview')
    } else if (key === 'supervisor') {
      await expect(page.getByRole('heading', { name: 'Carga por agente' })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Mi trabajo' })).toBeVisible()
      await expect(page.getByRole('navigation', { name: 'Navegación móvil' }).getByRole('link', { name: 'Inicio' })).toHaveAttribute('href', '/')
      await page.goto('/supervision')
      await expect(page).toHaveURL(/\/$/)
      await expect(page.getByRole('heading', { name: 'Supervisión', exact: true })).toBeVisible()
    } else {
      await expect(page.getByText('Supervisores activos')).toBeVisible()
      await expect(page.getByRole('link', { name: /Ver Supervisión/ })).toHaveAttribute('href', '/supervision')
      expect(requests).not.toContain('/api/supervision')
      await page.goto('/administracion')
      await expect(page).toHaveURL(/\/$/)
      await page.getByRole('link', { name: /Ver Supervisión/ }).click()
      await expect(page).toHaveURL(/\/supervision$/)
      await expect(page.getByRole('heading', { name: 'Supervisión', exact: true })).toBeVisible()
    }
  })
}
