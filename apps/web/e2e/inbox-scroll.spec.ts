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
    id, status: index === 0 ? 'open' : 'closed', assigned_agent_id: 'agent', unread_count: index === 0 ? 2 : 0, assignment_version: 0,
    last_message_at: '2026-11-02T12:35:00Z',
    contact: { name: names[index], whatsapp_number: `+52000000000${index}` },
    last_message_preview: messages[id]!.at(-1)!.body,
  }))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname: path, searchParams } = new URL(route.request().url())
    const conversation = conversations.find(({ id }) => path === `/api/conversations/${id}`)
    const data = path === '/api/me'
      ? { id: 'agent', display_name: 'Soporte de prueba', email: 'soporte@example.test', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign', 'ticket.reply'] }
      : path === '/api/conversations' ? conversations.filter(({ status }) => searchParams.get('status') === 'closed' ? status === 'closed' : status !== 'closed')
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
    const views = page.getByRole('navigation', { name: 'Estado de las conversaciones' })
    await expect(views.getByRole('link', { name: 'Abiertas' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: /Cliente Dos/ })).toHaveCount(0)
    const row = page.getByRole('link', { name: /Cliente Uno/ })
    await expect(row.getByText('Mensajes sin leer:', { exact: false })).toBeAttached()
    if (width === 390) {
      await expect(row.locator('[data-conversation-avatar]')).toBeHidden()
      await expect(row.getByText('Cliente Uno')).toHaveCSS('font-size', '16px')
      await expect(page.getByRole('searchbox', { name: 'Buscar clientes o mensajes' })).toHaveCSS('font-size', '16px')
    }
    await row.click()
    await expect.poll(() => bottomGap(page, 'chat-1')).toBeLessThanOrEqual(1)
    if (width === 390) await page.getByRole('link', { name: 'Volver a conversaciones' }).click()
    await views.getByRole('link', { name: 'Cerradas' }).click()
    await expect(views.getByRole('link', { name: 'Cerradas' })).toHaveAttribute('aria-current', 'page')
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

test.describe('Conversaciones en móvil', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('mantiene una sola cabecera y el compositor crece hasta cuatro líneas', async ({ page }) => {
    await mockInbox(page)
    await page.goto('/inbox/chat-1')
    const composer = page.getByRole('textbox', { name: 'Escribe tu respuesta' })
    const more = page.getByRole('button', { name: 'Acciones de la conversación' })
    const attach = page.getByRole('button', { name: 'Adjuntar incidencia' })
    const history = page.getByRole('list', { name: 'Historial de mensajes' }).locator('..')

    await expect(more).toBeVisible()
    await expect(composer).toHaveCSS('height', '40px')
    const historyHeight = (await history.boundingBox())!.height
    await expect(attach).toHaveCount(0)
    await more.click()
    await expect(attach).toBeVisible()
    expect((await history.boundingBox())!.height).toBe(historyHeight)
    await more.press('Escape')
    await expect(more).toBeFocused()
    await expect(attach).toHaveCount(0)

    await composer.fill('uno\ndos')
    await expect(composer).toHaveCSS('height', '64px')
    await composer.fill('uno\ndos\ntres\ncuatro')
    await expect(composer).toHaveCSS('height', '112px')
    await composer.fill('uno\ndos\ntres\ncuatro\ncinco')
    await expect(composer).toHaveCSS('height', '112px')
    expect(await composer.evaluate((node) => node.scrollHeight)).toBeGreaterThan(112)
    await composer.fill('texto largo '.repeat(8))
    expect((await composer.boundingBox())!.height).toBeGreaterThan(40)
    await composer.fill('')
    await expect(composer).toHaveCSS('height', '40px')
    await expect.poll(() => bottomGap(page, 'chat-1')).toBeLessThanOrEqual(1)
  })

  test('separa el menú del borde inferior y compacta solo el historial al escribir', async ({ page }) => {
    await mockInbox(page)
    await page.addInitScript(() => {
      // Headless browsers do not open an OS keyboard; replicate WebKit's visible viewport.
      const viewport = new EventTarget()
      let keyboardHeight = 0
      let top = 0
      Object.defineProperties(viewport, {
        height: { get: () => window.innerHeight - keyboardHeight },
        scale: { value: 1 },
        offsetTop: { get: () => top },
      })
      Object.defineProperty(window, 'visualViewport', { value: viewport })
      window.addEventListener('message', ({ data }) => {
        if (data?.type !== 'test-keyboard') return
        keyboardHeight = data.height
        top = data.top
        viewport.dispatchEvent(new Event('resize'))
      })
    })
    await page.goto('/inbox')
    const nav = page.getByRole('navigation', { name: 'Navegación móvil' })
    await expect(nav).toBeVisible()
    expect(await nav.evaluate((node) => parseFloat(getComputedStyle(node).paddingBottom))).toBeGreaterThanOrEqual(8)

    await page.getByRole('link', { name: /Cliente Uno/ }).click()
    const heading = page.getByRole('heading', { name: 'Cliente Uno' })
    await expect(heading).toBeVisible()
    const history = page.getByRole('list', { name: 'Historial de mensajes' }).locator('..')
    const composer = page.getByPlaceholder('Escribe tu respuesta…')
    const startHeight = (await history.boundingBox())!.height
    const startHeader = (await heading.boundingBox())!
    const startComposer = (await composer.boundingBox())!
    const shell = page.locator('.app-shell')
    await expect(shell).toHaveCSS('position', 'fixed')
    await expect(composer).not.toBeFocused()
    // iOS may zoom when focusing small text controls. Keep pinch zoom available.
    await expect(composer).toHaveCSS('font-size', '16px')
    await expect(page.locator('meta[name="viewport"]')).not.toHaveAttribute('content', /user-scalable|maximum-scale/)
    await composer.tap()
    await expect(composer).toBeFocused()
    expect((await heading.boundingBox())!.y).toBe(startHeader.y)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await page.evaluate(() => window.postMessage({ type: 'test-keyboard', height: 290, top: 12 }, '*'))
    await expect.poll(async () => (await history.boundingBox())!.height).toBeLessThan(startHeight - 250)
    const shrunkHeader = (await heading.boundingBox())!
    const shrunkComposer = (await composer.boundingBox())!
    expect(shrunkHeader.height).toBe(startHeader.height)
    // It stays in the same position relative to the visible viewport, even if iOS pans it.
    expect(shrunkHeader.y - 12).toBeCloseTo(startHeader.y)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    expect(shrunkComposer.height).toBe(startComposer.height)
    expect(shrunkComposer.y).toBeLessThan(startComposer.y - 250)
    await expect.poll(() => bottomGap(page, 'chat-1')).toBeLessThanOrEqual(1)

    await composer.blur()
    await page.evaluate(() => window.postMessage({ type: 'test-keyboard', height: 0, top: 0 }, '*'))
    await expect.poll(async () => (await history.boundingBox())!.height).toBe(startHeight)
  })
})
