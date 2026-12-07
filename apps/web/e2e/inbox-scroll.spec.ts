import { expect, test, type Page } from '@playwright/test'

const ids = ['chat-1', 'chat-2'] as const
const names = ['Cliente Uno', 'Cliente Dos'] as const

function message(id: string, sequence: number) {
  return {
    id: `${id}-${sequence}`, conversation_id: id, direction: 'in',
    body: `Mensaje ${sequence} de ${id}`, created_at: new Date(Date.UTC(2026, 10, 2, 12, sequence)).toISOString(),
  }
}

async function mockInbox(page: Page) {
  const messages = Object.fromEntries(ids.map((id) => [id, Array.from({ length: 35 }, (_, i) => message(id, i + 1))]))
  const conversations = ids.map((id, index) => ({
    id, status: 'open', assigned_agent_id: 'agent', unread_count: 0, assignment_version: 0,
    contact: { name: names[index], whatsapp_number: `+52000000000${index}` },
    last_message_preview: messages[id]!.at(-1)!.body,
  }))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname
    const conversation = conversations.find(({ id }) => path === `/api/conversations/${id}`)
    const data = path === '/api/me'
      ? { id: 'agent', display_name: 'Soporte de prueba', email: 'soporte@example.test', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign'] }
      : path === '/api/conversations' ? conversations
        : conversation ? { conversation, messages: messages[conversation.id] }
          : []
    return route.fulfill({ json: { data } })
  })
  return (id: typeof ids[number], sequence: number) => messages[id]!.push(message(id, sequence))
}

async function bottomGap(page: Page, id: string) {
  return page.locator('ol').getByText(`Mensaje 35 de ${id}`, { exact: true }).evaluate((message) => {
    let scroller = message.parentElement
    while (scroller && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight) throw new Error('El historial debe desbordar')
    return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
  })
}

for (const width of [390, 1440]) {
  test(`/inbox abre el último mensaje al elegir y cambiar de chat (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 })
    await mockInbox(page)
    await page.goto('/inbox')
    await page.getByRole('link', { name: /Cliente Uno/ }).click()
    await expect.poll(() => bottomGap(page, 'chat-1')).toBeLessThanOrEqual(1)
    if (width === 390) await page.getByRole('link', { name: 'Volver a conversaciones' }).click()
    await page.getByRole('link', { name: /Cliente Dos/ }).click()
    await expect.poll(() => bottomGap(page, 'chat-2')).toBeLessThanOrEqual(1)
  })
}

test('/inbox sigue mensajes nuevos sin mover a quien lee el historial', async ({ page }) => {
  const append = await mockInbox(page)
  await page.goto('/inbox/chat-1')
  await expect.poll(() => bottomGap(page, 'chat-1')).toBeLessThanOrEqual(1)
  append('chat-1', 36)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText('Mensaje 36 de chat-1', { exact: true })).toBeVisible()
  await expect.poll(() => bottomGap(page, 'chat-1')).toBeLessThanOrEqual(1)

  const history = page.getByRole('list', { name: 'Historial de mensajes' }).locator('..')
  await history.evaluate((element) => { element.scrollTop = 120 })
  await expect.poll(() => history.evaluate((element) => element.scrollTop)).toBe(120)
  // Allow the native scroll event to be delivered before triggering a refresh.
  await page.evaluate(() => new Promise(requestAnimationFrame))
  append('chat-1', 37)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText('Mensaje 37 de chat-1', { exact: true })).toBeAttached()
  await expect.poll(() => history.evaluate((element) => element.scrollTop)).toBe(120)
})
