import { expect, test, type Page } from '@playwright/test'

const supportId = '82222222-2222-4222-8222-222222222222'
const supervisorId = '83333333-3333-4333-8333-333333333333'

async function mockAccount(page: Page, viewerRole = 'admin', accountRole = 'soporte', suspended = false) {
  const saves: unknown[] = []
  let assigned: string | null = suspended ? 'unavailable-supervisor' : null
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const { pathname } = new URL(route.request().url())
    const user = { id: supportId, display_name: 'Agente de prueba', email: 'agent@example.test', role: accountRole, role_key: accountRole, suspended_at: suspended ? '2026-12-09T12:00:00Z' : null, open_count: 0, closed_count: 0, total_count: 0 }
    switch (pathname) {
      case '/api/me':
        return route.fulfill({ json: { data: { id: 'admin', email: 'admin@example.test', display_name: 'Gestor de prueba', role: viewerRole, role_key: viewerRole, permissions: ['admin.assignRole', 'admin.viewAccounts'] } } })
      case '/api/roles':
        return route.fulfill({ json: { data: [{ key: accountRole, name: 'Agente' }] } })
      case '/api/users/assignable':
        return route.fulfill({ json: { data: [
          { id: supervisorId, display_name: 'Supervisor de prueba', role_key: 'supervisor' },
          { id: 'another-admin', display_name: 'Otro administrador', role_key: 'admin' },
          { id: 'custom', display_name: 'Otro rol', role: 'supervisor', role_key: 'custom' },
        ] } })
      case `/api/users/${supportId}`:
        return route.fulfill({ json: { data: user } })
      case `/api/users/${supportId}/supervisor`:
        if (route.request().method() === 'PATCH') {
          const body = route.request().postDataJSON() as { supervisor_id: string | null }
          saves.push(body)
          assigned = body.supervisor_id
        }
        return route.fulfill({ json: { data: { supervisor_id: assigned } } })
      default:
        return route.fulfill({ json: { data: [] } })
    }
  })
  return saves
}

test('admin can set or remove a supervisor on a support account', async ({ page }) => {
  const saves = await mockAccount(page)
  await page.goto(`/users/${supportId}`)
  const picker = page.getByLabel('Supervisor', { exact: true })
  const save = page.getByRole('button', { name: 'Guardar supervisor' })
  await expect(picker).toBeEnabled()
  await expect(picker.locator('option')).toHaveText(['Sin supervisor', 'Supervisor de prueba'])
  await expect(save).toBeDisabled()
  await picker.selectOption(supervisorId)
  await save.click()
  await expect(page.getByLabel('Avisos').getByText('Supervisor actualizado.')).toBeVisible()
  await picker.selectOption('')
  await save.click()
  await expect(page.getByLabel('Avisos').getByText('Supervisor retirado.')).toBeVisible()
  expect(saves).toEqual([{ supervisor_id: supervisorId }, { supervisor_id: null }])
})

test('admin can clear a suspended support account’s unavailable supervisor', async ({ page }) => {
  const saves = await mockAccount(page, 'admin', 'soporte', true)
  await page.goto(`/users/${supportId}`)
  const picker = page.getByLabel('Supervisor', { exact: true })
  await expect(picker).toHaveValue('unavailable-supervisor')
  await expect(picker.locator('option', { hasText: 'Supervisor de prueba' })).toBeDisabled()
  await picker.selectOption('')
  await page.getByRole('button', { name: 'Guardar supervisor' }).click()
  await expect(page.getByLabel('Avisos').getByText('Supervisor retirado.')).toBeVisible()
  expect(saves).toEqual([{ supervisor_id: null }])
})

for (const [viewer, account] of [['supervisor', 'soporte'], ['admin', 'supervisor']]) {
  test(`does not expose assignment when viewer is ${viewer} and account is ${account}`, async ({ page }) => {
    await mockAccount(page, viewer, account)
    await page.goto(`/users/${supportId}`)
    await expect(page.getByRole('heading', { name: 'Agente de prueba' })).toBeVisible()
    await expect(page.getByLabel('Supervisor', { exact: true })).toHaveCount(0)
  })
}
