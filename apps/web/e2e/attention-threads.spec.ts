import { test, expect } from '@playwright/test'

test('finaliza un hilo sin cerrar su incidencia y conserva el responsable visible', async ({ page }) => {
  const id = '11e39c3e-e58f-47e5-a760-b78d06464cee'
  const at = '2026-12-10T13:25:00.000Z'
  let finalized = false
  const requested: unknown[] = []
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url())
    const conversation = {
      id, status: finalized ? 'closed' : 'open', assigned_agent_id: 'agent',
      assignment_version: 2, unread_count: 0, last_message_at: at,
      contact: { name: 'Alejandro', whatsapp_number: '+520000000000' },
      assigned_agent: { id: 'agent', display_name: 'Raúl' },
    }
    if (pathname === '/api/me') return route.fulfill({ json: { data: {
      id: 'agent', display_name: 'Raúl', role_key: 'soporte', role: 'soporte',
      permissions: ['conversation.read', 'conversation.assign', 'ticket.read'],
    } } })
    if (pathname === `/api/conversations/${id}/finalize`) {
      requested.push(route.request().postDataJSON())
      finalized = true
      return route.fulfill({ json: { data: { finalized_at: at } } })
    }
    const data = pathname === '/api/conversations' ? finalized ? [] : [conversation]
      : pathname === `/api/conversations/${id}` ? { conversation, messages: [{
        id: 'message', conversation_id: id, direction: 'in', body: 'Envío las fotos mañana', created_at: at,
      }] }
        : pathname.endsWith('/incidents') ? [{ id: 'ticket', name: 'Pedido sin entregar', status: 'in_progress', updated_at: at }]
          : pathname.endsWith('/notes') ? [{ id: 'note', body: 'Esperar fotos', created_at: at, author: { display_name: 'Raúl' } }]
            : []
    return route.fulfill({ json: { data } })
  })
  await page.goto(`/inbox/${id}`)
  await expect(page.getByRole('textbox', { name: 'Escribe tu respuesta' })).toBeVisible()
  await page.getByRole('button', { name: 'Acciones de la conversación' }).click()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Finalizar atención' }).click()
  await expect(page.getByText('Atención finalizada. El historial es de solo lectura.')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Escribe tu respuesta' })).toHaveCount(0)
  await expect(page.getByText('Envío las fotos mañana')).toBeVisible()
  await expect(page.getByText('Esperar fotos')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Pedido sin entregar' })).toBeVisible()
  await expect(page.getByText('En seguimiento', { exact: true })).toBeVisible()
  expect(requested).toEqual([{ expected_version: 2, last_message_at: at }])
})
