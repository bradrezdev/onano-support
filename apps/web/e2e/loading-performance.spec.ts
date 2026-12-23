import { expect, test } from '@playwright/test'

test('el inicio de sesión no carga pantallas privadas ni ajustes de color', async ({ page }) => {
  const requests: string[] = []
  page.on('request', request => requests.push(new URL(request.url()).pathname))
  await page.route('**/api/**', route => route.fulfill({ status: 401, json: { code: 'unauthorized' } }))
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible()
  await expect.poll(() => requests.filter(path => path === '/api/me').length).toBe(1)
  expect(requests.some(path => path === '/api/role-colors')).toBe(false)
  expect(requests.some(path => /TicketDetailPage|FlowEditorPage|ConversationDetailPage/.test(path))).toBe(false)
})

test('el chat móvil difiere las consultas de detalles y del equipo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const requests: string[] = []
  const conversation = {
    id: 'synthetic-chat', contact_id: 'synthetic-contact', status: 'open',
    assigned_agent_id: 'agent', unread_count: 0, assignment_version: 1,
    contact: { id: 'synthetic-contact', name: 'Cliente de prueba', whatsapp_number: '+520000000000' },
  }
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    requests.push(path)
    const data = path === '/api/me'
      ? { id: 'agent', display_name: 'Supervisor de prueba', role_key: 'supervisor', role: 'supervisor',
          permissions: ['conversation.read', 'conversation.assign', 'conversation.reassign', 'ticket.read'] }
      : path === '/api/conversations' ? [conversation]
      : path === '/api/conversations/synthetic-chat' ? { conversation, messages: [{ id: 'm1', direction: 'in', body: 'Hola de prueba', created_at: '2026-12-23T12:00:00Z' }] }
      : path === '/api/conversations/unread' ? { has_unread: false }
      : []
    return route.fulfill({ json: { data } })
  })
  await page.goto('/inbox/synthetic-chat')
  await expect(page.getByText('Hola de prueba')).toBeVisible()
  const sections = ['closed-history','incidents','notes'].map(section => `/api/conversations/synthetic-chat/${section}`)
  expect(sections.every(path => !requests.includes(path))).toBe(true)
  expect(requests).not.toContain('/api/users/assignable')
  await page.getByRole('button', { name: 'Acciones de la conversación' }).click()
  await page.getByRole('button', { name: 'Detalles', exact: true }).click()
  expect(requests).not.toContain('/api/users/assignable')
  await expect(page.getByRole('complementary', { name: 'Detalle del contacto' })).toBeVisible()
  await expect.poll(() => sections.every(path => requests.includes(path))).toBe(true)
  await page.getByRole('button', { name: 'Volver al chat' }).click()
  await expect(page.getByText('Hola de prueba')).toBeVisible()
})
