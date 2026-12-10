import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 1440, height: 900 } })

test('la ficha separa cada hilo cerrado y abre sus propias notas e incidencias', async ({ page }) => {
  const contact = { id: 'customer', name: 'Cliente de prueba', whatsapp_number: '+520000000000' }
  const newer = 'b4f333d6-3a6c-48d4-84d0-41798b8e9662'
  const older = 'f2c8e049-8af0-4af0-aa80-7cedc61647d2'
  const active = 'cfd386eb-eab0-41f0-90d2-d2dba889a201'
  const requests: string[] = []
  const threads = [
    {
      id: older, status: 'closed', last_message_preview: 'Primer envío',
      last_message_at: '2026-12-05T18:00:00Z', finalized_at: '2026-12-06T18:00:00Z',
      unread_count: 2, assigned_agent: { id: 'raul', display_name: 'Raúl' },
    },
    {
      id: active, status: 'open', last_message_preview: 'Envío actual',
      last_message_at: '2026-12-10T18:00:00Z', finalized_at: null, unread_count: 1,
    },
    {
      id: newer, status: 'closed', last_message_preview: 'Segundo envío',
      last_message_at: '2026-12-04T18:00:00Z', finalized_at: '2026-12-08T18:00:00Z',
      unread_count: 0, assigned_agent: { id: 'adrian', display_name: 'Adrián' },
    },
  ]
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url())
    requests.push(pathname)
    if (pathname === '/api/me') return route.fulfill({ json: { data: {
      id: 'supervisor', display_name: 'Supervisión', role_key: 'supervisor', role: 'supervisor',
      permissions: ['contact.read', 'conversation.read', 'conversation.reassign', 'ticket.read'],
    } } })
    if (pathname === '/api/contacts/customer') return route.fulfill({ json: { data: {
      contact, tickets: [], major_incidents: [], themes: [], conversations: threads,
      counts: { tickets_total: 0, tickets_open: 0, major_total: 0, conversations_total: 3 },
    } } })
    const selected = threads.find(({ id }) => pathname === `/api/conversations/${id}`)
    const data = selected ? {
      conversation: { ...selected, contact, assigned_agent_id: selected.assigned_agent?.id },
      messages: [{ id: 'message', direction: 'in', body: 'Entregaron la caja', created_at: selected.last_message_at }],
    } : pathname === `/api/conversations/${older}/notes` ? [
      { id: 'note', body: 'Esperar fotos del primer envío', created_at: threads[0]!.last_message_at, author: { display_name: 'Raúl' } },
    ] : pathname === `/api/conversations/${older}/incidents` ? [
      { id: 'ticket', name: 'Pedido del primer envío', status: 'in_progress', updated_at: threads[0]!.last_message_at },
    ] : []
    return route.fulfill({ json: { data } })
  })
  await page.goto('/contacts/customer')
  const archive = page.getByRole('region', { name: 'Conversaciones cerradas' })
  const closedLinks = archive.getByRole('link')
  await expect(closedLinks).toHaveCount(2)
  await expect(closedLinks.first()).toHaveText(/Segundo envío.*Adrián/)
  await expect(closedLinks.last()).toHaveText(/Primer envío.*Raúl/)
  await expect(archive.locator('time').first()).toHaveAttribute('datetime', '2026-12-08T18:00:00Z')
  await expect(archive.getByLabel('2 sin leer')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Conversaciones activas' }).getByRole('link')).toHaveText(/Envío actual/)
  expect(requests.some((path) => path.endsWith('/notes') || path.endsWith('/incidents'))).toBe(false)

  await closedLinks.last().click()
  await expect(page).toHaveURL(new RegExp(`/inbox/${older}\\?estado=cerradas$`))
  await expect(page.getByText('Atención finalizada. El historial es de solo lectura.')).toBeVisible()
  await expect(page.getByText('Entregaron la caja')).toBeVisible()
  await expect(page.getByText('Esperar fotos del primer envío')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Pedido del primer envío' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Escribe tu respuesta' })).toHaveCount(0)
  expect(requests).not.toContain(`/api/conversations/${newer}/notes`)
  expect(requests).not.toContain(`/api/conversations/${newer}/incidents`)
})
