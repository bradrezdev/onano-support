import { expect, test, type Page } from '@playwright/test'

const userId = '82222222-2222-4222-8222-222222222222'
const roleNames = [
  { key: 'supervisor', name: 'Supervisor regional' },
  { key: 'soporte', name: 'Soporte' },
  { key: 'quality_lead', name: 'Coordinación de calidad' },
]

async function mockUserAdmin(page: Page, permissions = ['admin.assignRole']) {
  const user = {
    id: userId, display_name: 'Agente de prueba', email: 'agent@example.test',
    role_key: 'supervisor', role: 'supervisor', suspended_at: null,
    open_count: 0, closed_count: 0, total_count: 0,
  }
  const changes: unknown[] = []
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const { pathname } = new URL(route.request().url())
    switch (pathname) {
      case '/api/me':
        return route.fulfill({ json: { data: {
          id: 'admin', email: 'admin@example.test', display_name: 'Admin de prueba',
          role: 'admin', role_key: 'admin', permissions,
        } } })
      case '/api/roles':
        return route.fulfill({ json: { data: roleNames } })
      case `/api/users/${userId}`:
        if (route.request().method() === 'PATCH') {
          const body = route.request().postDataJSON() as { role?: string }
          changes.push(body)
          if (body.role) user.role_key = body.role
        }
        return route.fulfill({ json: { data: user } })
      default:
        return route.fulfill({ json: { data: [] } })
    }
  })
  return changes
}

test('shows the server role names at iPhone width and sends the stable role key', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const changes = await mockUserAdmin(page)
  await page.goto(`/users/${userId}`)

  const trigger = page.getByRole('button', { name: 'Cambiar rol Supervisor regional' })
  const panel = page.getByRole('list', { name: 'Roles disponibles' })
  await expect(panel).toBeHidden()
  await trigger.focus()
  await trigger.press('Enter')
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(panel.getByRole('button', { name: 'Supervisor regional' })).toHaveAttribute('aria-current', 'true')
  await expect(panel.getByRole('button', { name: 'Soporte' })).toBeVisible()
  const custom = panel.getByRole('button', { name: 'Coordinación de calidad' })
  await expect(custom).toBeVisible()
  await custom.press('Escape')
  await expect(panel).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()

  await custom.click()
  const confirmation = page.getByRole('alertdialog', { name: '¿Cambiar el rol?' })
  await expect(confirmation).toBeVisible()
  await confirmation.getByRole('button', { name: 'Cancelar' }).click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  expect(changes).toEqual([])
  await trigger.click()

  const response = page.waitForResponse((res) => res.url().endsWith(`/api/users/${userId}`) && res.request().method() === 'PATCH')
  await custom.click()
  await expect(confirmation).toContainText('Coordinación de calidad')
  await confirmation.getByRole('button', { name: 'Cambiar rol', exact: true }).click()
  await response
  expect(changes).toEqual([{ role: 'quality_lead' }])
  await expect(page.getByRole('button', { name: 'Cambiar rol Coordinación de calidad' })).toBeVisible()
})

test('shows the role name without an editor when the viewer can only suspend', async ({ page }) => {
  const changes = await mockUserAdmin(page, ['admin.suspendUser'])
  await page.goto(`/users/${userId}`)
  await expect(page.getByText('Supervisor regional', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Suspender' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Cambiar rol/ })).toHaveCount(0)
  expect(changes).toEqual([])
})
