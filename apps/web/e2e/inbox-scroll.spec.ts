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

test.describe('Conversaciones en móvil', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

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
