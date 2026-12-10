import { expect, test, type Page } from '@playwright/test'

const tickets = [
  { id: 'incident-1', name: 'Aclaración de envío', status: 'open', assigned_to: 'agent', assigned_name: 'Ana Soporte',
    category_name: 'Logística', project_name: 'Pedidos de México', stage_name: 'En revisión',
    priority: 'urgent', due_at: '2000-01-01T00:00:00Z', is_major: true, updated_at: '2026-12-10T09:00:00Z' },
  { id: 'incident-2', name: 'Devolución de pedido', status: 'closed', assigned_to: null, updated_at: '2026-12-10T08:00:00Z' },
]

async function mockIncidents(page: Page, canCreate = true) {
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (pathname === '/api/me') return route.fulfill({ json: { data: {
      id: 'admin', display_name: 'Cuenta de prueba', email: 'admin@example.test', role: 'admin', role_key: 'admin',
      permissions: canCreate ? ['ticket.read', 'ticket.create'] : ['ticket.read'],
    } } })
    if (pathname === '/api/tickets/activity') {
      return route.fulfill({ json: { data: [{
        id: 'activity-1', ticket_id: 'incident-2', ticket_name: tickets[1]!.name,
        actor_name: 'Ana', action: 'closed', label: 'cerró la incidencia', created_at: '2026-12-10T09:00:00Z',
      }] } })
    }
    if (pathname === '/api/tickets/search') {
      return route.fulfill({ json: { data: [{ ...tickets[0], contact_name: 'María Prueba' }] } })
    }
    if (pathname === '/api/tickets') {
      const status = searchParams.get('status')
      return route.fulfill({ json: { data: status ? tickets.filter((ticket) => ticket.status === status) : tickets } })
    }
    return route.fulfill({ json: { data: [] } })
  })
}

test('lista agrega categoría y Columnas conserva el filtro por estado', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockIncidents(page)
  await page.goto('/incidencias')
  const list = page.getByRole('button', { name: 'Lista' })
  const columns = page.getByRole('button', { name: 'Columnas' })
  await expect(list).toHaveAttribute('aria-pressed', 'true')
  const table = page.getByRole('table')
  await expect(table.getByRole('link')).toHaveCount(2)
  await expect(table.getByRole('columnheader', { name: 'Categoría' })).toBeVisible()
  await expect(table.getByRole('row', { name: /Aclaración de envío/ }).getByRole('cell', { name: 'Logística' })).toBeVisible()
  const activity = page.getByRole('complementary', { name: 'Actividad reciente' })
  await expect(activity.getByRole('link', { name: /Devolución de pedido/ })).toHaveAttribute('href', '/incidencias/incident-2')
  expect((await activity.boundingBox())!.x).toBeGreaterThan((await table.boundingBox())!.x + (await table.boundingBox())!.width)
  await expect(page.getByRole('link', { name: 'Nueva incidencia' })).toHaveAttribute('href', '/incidencias/nueva')

  await columns.click()
  const board = page.getByRole('group', { name: 'Columnas de incidencias' })
  const open = board.getByRole('region', { name: 'Abiertas' })
  const inProgress = board.getByRole('region', { name: 'En curso' })
  const closed = board.getByRole('region', { name: 'Cerradas' })
  const shipment = open.getByRole('link', { name: 'Aclaración de envío' })
  await expect(shipment.getByText('En revisión')).toBeVisible()
  await expect(shipment.getByText('Pedidos de México')).toBeVisible()
  await expect(shipment.getByText('Ana Soporte')).toBeVisible()
  await expect(shipment.getByText('Logística')).toBeVisible()
  await expect(shipment.getByText('Vencida')).toBeVisible()
  await expect(shipment.getByText('Urgente')).toBeVisible()
  await expect(shipment.getByText('Incidencia mayor')).toBeVisible()
  await expect(closed.getByText('Sin proyecto')).toBeVisible()
  await expect(closed.getByText('Sin etapa')).toBeVisible()
  expect((await inProgress.boundingBox())!.x).toBeGreaterThan((await open.boundingBox())!.x)
  expect((await closed.boundingBox())!.x).toBeGreaterThan((await inProgress.boundingBox())!.x)

  await list.click()
  await page.getByRole('button', { name: 'Cerrada', exact: true }).click()
  await expect(page).toHaveURL(/status=closed/)
  await expect(page.getByRole('table').getByRole('link')).toHaveCount(1)
  await columns.click()
  await expect(board.getByRole('region')).toHaveCount(1)
  await expect(closed.getByRole('link')).toHaveCount(1)
  await expect(closed.getByRole('link', { name: 'Devolución de pedido' })).toHaveAttribute('href', '/incidencias/incident-2')
  await page.reload()
  await expect(columns).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Cerrada', exact: true })).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('searchbox', { name: 'Buscar incidencias' }).fill('María')
  await expect(shipment.getByText('María Prueba')).toBeVisible()
  await expect(shipment.getByText('En revisión')).toBeVisible()
  await list.click()
  await expect(page.getByRole('table').getByRole('cell', { name: 'María Prueba', exact: true })).toBeVisible()
})

test.describe('incidencias en móvil', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('mantiene los enlaces y no muestra crear sin permiso', async ({ page }) => {
    await mockIncidents(page, false)
    await page.goto('/incidencias')
    await expect(page.getByRole('table').getByRole('link')).toHaveCount(2)
    await expect(page.getByRole('link', { name: 'Nueva incidencia' })).toHaveCount(0)
    await expect(page.getByRole('table').getByText('Logística').first()).toBeVisible()
    // A preference written by the old Cuadrícula view also opens Columnas.
    await page.evaluate(() => localStorage.setItem('crm:incident-view:admin', 'grid'))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Columnas' })).toHaveAttribute('aria-pressed', 'true')
    const board = page.getByRole('group', { name: 'Columnas de incidencias' })
    await expect(board.getByRole('link')).toHaveCount(2)
    const first = (await board.getByRole('region', { name: 'Abiertas' }).boundingBox())!
    const second = (await board.getByRole('region', { name: 'Cerradas' }).boundingBox())!
    expect(second.y).toBeGreaterThan(first.y)
    expect(first.x + first.width).toBeLessThanOrEqual(390)
    const activity = page.getByRole('complementary', { name: 'Actividad reciente' })
    await expect(activity.getByRole('link')).toHaveCount(1)
    expect((await activity.boundingBox())!.y).toBeGreaterThan(second.y)
  })
})
