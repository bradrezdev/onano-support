import { expect, test } from '@playwright/test'

test('iniciar conversación y plantilla con consentimiento; reenviar a otro chat explícitamente', async ({ page }) => {
  const contact = { id: 'customer-new', name: 'Persona nueva', whatsapp_number: '+525550000000' }
  const conversation = { id: 'chat-new', contact_id: contact.id, status: 'open', assigned_agent_id: null as string | null, unread_count: 0, assignment_version: 1, contact }
  const target = { ...conversation, assigned_agent_id: 'operator', id: 'chat-other', contact: { id: 'other', name: 'Otro destinatario', whatsapp_number: '+525551111111' } }
  const outgoing: unknown[] = []
  const forwards: unknown[] = []
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    const method = route.request().method()
    let data: unknown = []
    if (path === '/api/me') data = { id: 'operator', display_name: 'Operador', email: 'test@example.test', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign', 'contact.read', 'contact.create'] }
    else if (path === '/api/contacts' && method === 'POST') data = contact
    else if (path === '/api/conversations') data = method === 'POST' ? conversation : [conversation, target]
    else if (path === '/api/conversations/chat-new/take') { conversation.assigned_agent_id = 'operator'; data = conversation }
    else if (path === '/api/conversations/forward-recipients') data = [target]
    else if (path === '/api/conversations/start-template') data = { body: 'Hola, somos ONANO.' }
    else if (path === '/api/conversations/chat-new') data = { conversation, messages: [{ id: 'message-1', conversation_id: conversation.id, direction: 'in', body: 'Pedido de prueba', created_at: '2026-12-10T12:00:00Z' }] }
    else if (path === '/api/conversations/chat-new/messages' && method === 'POST') {
      outgoing.push(route.request().postDataJSON())
      data = { id: 'sent', conversation_id: conversation.id, direction: 'out', body: 'Hola, somos ONANO.', created_at: '2026-12-10T12:01:00Z' }
    } else if (path === '/api/messages/message-1/forward' && method === 'POST') {
      forwards.push(route.request().postDataJSON())
      data = { id: 'forwarded' }
    }
    return route.fulfill({ json: { data } })
  })
  await page.goto('/inbox')
  await page.getByRole('button', { name: 'Nueva conversación' }).click()
  await page.getByRole('button', { name: 'Añadir una persona nueva' }).click()
  await page.getByLabel('Nombre', { exact: true }).fill(contact.name)
  await page.getByLabel('WhatsApp (con código de país)').fill(contact.whatsapp_number)
  await page.getByRole('button', { name: 'Abrir conversación' }).click()
  await expect(page).toHaveURL(/\/inbox\/chat-new$/)
  await page.getByRole('button', { name: 'Tomar', exact: true }).click()
  await page.getByRole('button', { name: 'Usar plantilla de WhatsApp' }).click()
  const send = page.getByRole('button', { name: 'Enviar plantilla', exact: true })
  await expect(send).toBeDisabled()
  await page.getByRole('checkbox', { name: /Confirmo que el destinatario/ }).check()
  await send.click()
  await expect.poll(() => outgoing).toEqual([{ start_template: { confirmed_body: 'Hola, somos ONANO.', opt_in: true } }])
  await expect(page.getByRole('dialog', { name: 'Enviar plantilla de WhatsApp' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Reenviar mensaje', exact: true }).first().click()
  const forward = page.getByRole('button', { name: 'Confirmar y reenviar' })
  await expect(forward).toBeDisabled()
  await page.getByRole('radio', { name: /Otro destinatario/ }).check()
  await forward.click()
  await expect.poll(() => forwards).toEqual([{ destination_id: target.id }])
  await expect(page.getByRole('status').filter({ hasText: 'Mensaje reenviado.' })).toBeVisible()
})
