import { expect, test, type Page } from '@playwright/test'

const inboxLink = 'http://127.0.0.1:4177/orden?q=2&ref=3'
const conversation = {
  id: 'chat-1', contact_id: 'customer-1', status: 'open', assigned_agent_id: 'operator', unread_count: 0, assignment_version: 1,
  contact: { id: 'customer-1', name: 'Cliente de prueba', whatsapp_number: '+52000000000' },
}

async function openChat(page: Page) {
  const sent: string[] = []
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const path = new URL(route.request().url()).pathname
    const data = path === '/api/me'
      ? { id: 'operator', display_name: 'Operador de prueba', email: 'operador@example.test', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign', 'conversation.escalate', 'contact.read', 'ticket.reply'] }
      : path === '/api/conversations' ? [conversation]
      : path === '/api/conversations/chat-1' ? {
        conversation,
        messages: [{
          id: 'message-1', conversation_id: conversation.id, direction: 'in',
          body: `Pedido: (${inboxLink}).\nwww.ejemplo.test/entrega\njavascript:alert(1)`,
          created_at: '2026-12-10T12:00:00.000Z',
        }],
      } : path === '/api/contacts/customer-1' ? {
        contact: conversation.contact, tickets: [], major_incidents: [], conversations: [], themes: [],
        counts: { tickets_total: 0, tickets_open: 0, major_total: 0, conversations_total: 0 },
      } : []
    if (path === '/api/conversations/chat-1/messages' && route.request().method() === 'POST') {
      const body = route.request().postDataJSON().body as string
      sent.push(body)
      return route.fulfill({ json: { data: {
        id: `sent-${sent.length}`, conversation_id: conversation.id, direction: 'out', body,
        created_at: '2026-12-10T12:00:01.000Z',
      } } })
    }
    return route.fulfill({ json: { data } })
  })
  await page.goto('/inbox/chat-1')
  return sent
}

test('abre enlaces del chat en otra pestaña, sin cambiar el hilo', async ({ page, context }) => {
  await context.route((url) => url.href === inboxLink, (route) => route.fulfill({ body: 'Destino de prueba' }))
  await openChat(page)
  const history = page.getByRole('list', { name: 'Historial de mensajes' })
  const link = history.getByRole('link', { name: `${inboxLink} (abre en una pestaña nueva)`, exact: true })
  await expect(link).toHaveAttribute('href', inboxLink)
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(history.getByRole('link', { name: /www.ejemplo.test\/entrega/ })).toHaveAttribute('href', 'https://www.ejemplo.test/entrega')
  await expect(history.getByRole('link', { name: /javascript/ })).toHaveCount(0)

  const popupReady = context.waitForEvent('page')
  await link.click()
  const popup = await popupReady
  await expect(popup).toHaveURL(inboxLink)
  await expect(page).toHaveURL(/\/inbox\/chat-1$/)
  expect(await popup.evaluate(() => window.opener === null)).toBe(true)
})

test('en PC, Shift+Enter agrega una línea y Enter envía una sola vez', async ({ page }) => {
  const sent = await openChat(page)
  const composer = page.getByRole('textbox', { name: 'Escribe tu respuesta' })
  await composer.fill('Primera línea')
  await composer.press('Shift+Enter')
  await composer.press('S')
  await expect(composer).toHaveValue('Primera línea\nS')
  expect(sent).toHaveLength(0)

  await composer.dispatchEvent('compositionstart', { data: '文' })
  await composer.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 })
  await composer.dispatchEvent('compositionend', { data: '文' })
  expect(sent).toHaveLength(0)

  await composer.press('Enter')
  await expect.poll(() => sent).toEqual(['Primera línea\nS'])
  await expect(composer).toHaveValue('')
  await composer.press('Enter')
  expect(sent).toHaveLength(1)
})

test.describe('teclado móvil', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('Enter conserva el salto de línea y solo el botón envía', async ({ page }) => {
    const sent = await openChat(page)
    const composer = page.getByRole('textbox', { name: 'Escribe tu respuesta' })
    await composer.fill('Primera línea')
    await composer.press('Enter')
    await composer.press('S')
    await expect(composer).toHaveValue('Primera línea\nS')
    expect(sent).toHaveLength(0)
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    await expect.poll(() => sent).toEqual(['Primera línea\nS'])
  })
})

for (const width of [320, 390, 800, 1440]) {
  test(`chat inspirado en Mensajes de iOS: perfil, menú y compositor (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 })
    await openChat(page)
    const header = page.locator('.chat-header')
    const name = header.getByRole('link', { name: 'Cliente de prueba', exact: true })
    await expect(name).toHaveAttribute('href', '/contacts/customer-1')
    await expect(header.locator('.chat-contact-avatar')).toBeVisible()
    const more = header.getByRole('button', { name: 'Acciones de la conversación' })
    const history = page.getByRole('list', { name: 'Historial de mensajes' })
    await expect(history.locator('.chat-incoming')).toHaveCSS('background-color', 'rgb(233, 233, 235)')
    const lastMessage = history.locator('li').last()
    const historyBox = await history.boundingBox()
    const lastBox = await lastMessage.boundingBox()
    expect(historyBox!.y + historyBox!.height - (lastBox!.y + lastBox!.height)).toBeLessThanOrEqual(20)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await more.click()
    const menu = page.getByRole('group', { name: 'Acciones disponibles' })
    await expect(menu.getByRole('button', { name: 'Solicitar apoyo' })).toBeVisible()
    await expect(menu.getByRole('button', { name: 'Adjuntar incidencia' })).toBeVisible()
    await expect(menu.getByRole('button', { name: 'Finalizar atención' })).toBeVisible()
    await more.press('Escape')
    await expect(menu).toHaveCount(0)
    const attachment = page.getByRole('button', { name: 'Adjuntar imagen, video, audio o PDF' })
    const chooserPromise = page.waitForEvent('filechooser')
    await attachment.click()
    const chooser = await chooserPromise
    await chooser.setFiles([])
    const composer = page.getByRole('textbox', { name: 'Escribe tu respuesta' })
    await composer.fill('Mensaje de prueba')
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    await expect(history.locator('.chat-outgoing')).toHaveCSS('background-color', 'rgb(0, 110, 220)')
    await name.click()
    await expect(page).toHaveURL(/\/contacts\/customer-1$/)
    await expect(page.getByRole('heading', { name: 'Cliente de prueba', exact: true })).toBeVisible()
  })
}

test('muestra la fecha y hora exactas por teclado y restaura el historial', async ({ page }) => {
  await openChat(page)
  const toggle = page.getByRole('button', { name: 'Mostrar horas exactas de los mensajes' })
  const viewport = page.locator('.chat-timestamp-viewport')
  await toggle.focus()
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(viewport).toHaveCSS('--timestamp-reveal', '112px')
  const timestamp = viewport.locator('.chat-exact-timestamp')
  await expect(timestamp).toHaveAttribute('datetime', '2026-12-10T12:00:00.000Z')
  await expect(timestamp).toContainText('10/12/26')
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(viewport).toHaveCSS('--timestamp-reveal', '0px')
})
test.describe('gesto de fechas en móvil', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('deslizar a la izquierda revela horas; desplazamiento vertical no las abre', async ({ page, context }) => {
    await openChat(page)
    const viewport = page.locator('.chat-timestamp-viewport')
    await expect(viewport).toBeVisible()
    const bounds = (await viewport.boundingBox())!
    const client = await context.newCDPSession(page)
    const x = bounds.x + bounds.width - 30, y = bounds.y + bounds.height / 2
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', tx: number, ty: number) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: tx, y: ty }] })
    await touch('touchStart', x, y)
    await touch('touchMove', x - 40, y)
    await touch('touchMove', x - 145, y)
    await expect(viewport).toHaveCSS('--timestamp-reveal', '112px')
    await touch('touchEnd', x - 145, y)
    await expect(viewport).toHaveCSS('--timestamp-reveal', '0px')
    await touch('touchStart', x, y)
    await touch('touchMove', x - 2, y - 80)
    await expect(viewport).toHaveCSS('--timestamp-reveal', '0px')
    await touch('touchEnd', x - 2, y - 80)
  })
})
