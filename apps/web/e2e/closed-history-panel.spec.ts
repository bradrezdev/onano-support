import { expect, test } from '@playwright/test'

test('consulta en el panel un hilo previo de otro agente y lo vincula sin escribir notas', async ({ page }) => {
  const current = '7f550028-0a64-4289-9f8d-2996fce23130'
  const old = '06aad80f-5739-47e8-a72b-f7b7738c7480'
  const ticket = '278703bc-013a-42ba-8022-49d036ab3f41'
  const date = '2026-12-10T18:18:00Z'
  const contact = { id: 'cliente', name: 'Alejandro', whatsapp_number: '+520000000000' }
  const archived = { id: old, contact, status: 'closed', assigned_agent_id: 'raul', assigned_agent: { display_name: 'Raúl' }, finalized_at: date, last_message_preview: 'Entrega anterior', unread_count: 0 }
  const active = { id: current, contact, status: 'open', assigned_agent_id: 'agent', unread_count: 0 }
  const incident = { id: ticket, name: 'Incidencia del envío', status: 'in_progress', updated_at: date }
  const posts: unknown[] = []
  let linked = false

  await page.setViewportSize({ width: 1440, height: 850 })
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    let data: unknown = []
    if (pathname === '/api/me') data = { id: 'agent', display_name: 'Adrián', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign', 'ticket.read', 'ticket.create'] }
    else if (pathname === '/api/conversations') data = searchParams.has('status') ? [] : [active]
    else if (pathname.endsWith('/closed-history')) data = [archived]
    else if (pathname === `/api/conversations/${old}`) data = {
      conversation: archived, messages: [{ id: 'old-message', direction: 'in', body: 'Me llegó otra caja', created_at: date }],
    }
    else if (pathname === `/api/conversations/${current}`) data = { conversation: active, messages: [] }
    else if (pathname === `/api/conversations/${old}/pending-incidents`) data = [incident]
    else if (pathname === `/api/conversations/${old}/incidents`) data = linked ? [incident] : []
    else if (pathname === `/api/conversations/${old}/tickets` && route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON())
      linked = true
      data = { ticket_id: ticket }
    }
    return route.fulfill({ json: { data } })
  })

  await page.goto(`/inbox/${current}`)
  const panel = page.getByRole('complementary', { name: 'Detalle del contacto' })
  await panel.getByRole('link', { name: /Entrega anterior.*Raúl/ }).click()
  await expect(page.getByText('Me llegó otra caja')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Escribe tu respuesta' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: 'Añadir nota interna' })).toHaveCount(0)
  await panel.getByRole('combobox', { name: 'Incidencia del cliente' }).selectOption(ticket)
  await panel.getByRole('button', { name: 'Vincular', exact: true }).click()
  await expect(panel.getByRole('link', { name: incident.name })).toBeVisible()
  expect(posts).toEqual([{ ticket_id: ticket, from_archive: true }])
  await page.getByRole('link', { name: 'Volver a la atención actual' }).click()
  await expect(page).toHaveURL(new RegExp(`/inbox/${current}$`))
})
