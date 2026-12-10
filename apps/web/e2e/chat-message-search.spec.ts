import { expect, test, type Page } from '@playwright/test'

const chatId = '11111111-1111-4111-8111-111111111111'
const firstId = '11111111-1111-4111-8111-111111111121'
const secondId = '11111111-1111-4111-8111-111111111122'
const lastId = '11111111-1111-4111-8111-111111111199'
const date = '2026-12-10T13:00:00.000Z'
const contact = { name: 'Cliente de prueba', whatsapp_number: '+520000000000' }
const conversation = {
  id: chatId, status: 'open', assigned_agent_id: 'agent', unread_count: 1, assignment_version: 0,
  last_message_at: date, last_message_preview: 'Lo más reciente', contact,
}

function message(id: string, body: string, direction: 'in' | 'out' = 'in', created_at = date) {
  return { id, body, direction, created_at, conversation_id: chatId }
}

async function mockChat(page: Page) {
  const seen: string[] = []
  let reads = 0
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    let data: unknown = []
    if (pathname === '/api/me') {
      data = { id: 'agent', display_name: 'Soporte', role: 'soporte', role_key: 'soporte', permissions: ['conversation.read', 'conversation.assign'] }
    } else if (pathname === '/api/conversations') {
      data = [conversation]
    } else if (pathname === '/api/conversations/search') {
      const query = searchParams.get('q')
      const cursor = searchParams.get('cursor')
      seen.push(`search:${query}:${cursor ?? ''}`)
      const hit = { conversation_id: chatId, created_at: date, contact_name: contact.name, whatsapp_number: contact.whatsapp_number }
      data = query !== 'factura'
        ? { items: [], next_cursor: null }
        : cursor
          ? { items: [{ ...hit, id: secondId, direction: 'out', snippet: 'Te envié la factura' }], next_cursor: null }
          : { items: [{ ...hit, id: firstId, direction: 'in', snippet: '¿Dónde veo la factura?' }], next_cursor: 'second' }
    } else if (pathname === `/api/conversations/${chatId}`) {
      const target = searchParams.get('message')
      if (target) {
        seen.push(`target:${target}`)
        const filler = Array.from({ length: 22 }, (_, i) => message(`context-${i}`, `Contexto ${i}`))
        const match = target === firstId
          ? message(firstId, '¿Dónde veo la factura?')
          : message(secondId, 'Te envié la factura', 'out')
        data = { conversation, messages: [...filler.slice(0, 11), match, ...filler.slice(11), message(lastId, 'Lo más reciente')] }
      } else {
        data = { conversation, messages: [message(lastId, 'Lo más reciente')] }
      }
    } else if (pathname.endsWith('/read')) {
      reads++
      data = { updated: false }
    }
    return route.fulfill({ json: { data } })
  })
  return { seen, readCount: () => reads }
}

test('muestra coincidencias individuales y salta a dos mensajes del mismo chat', async ({ page }) => {
  const { seen, readCount } = await mockChat(page)
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto('/inbox')
  const search = page.getByRole('searchbox', { name: 'Buscar mensajes' })
  await search.fill('factura')
  const results = page.getByRole('region', { name: 'Resultados de mensajes' })
  const incoming = results.getByRole('link', { name: /Dónde veo la factura.*Recibido/ })
  await expect(incoming).toBeVisible()
  await results.getByRole('button', { name: 'Cargar más mensajes' }).click()
  const outgoing = results.getByRole('link', { name: /Te envié la factura.*Enviado/ })
  await expect(outgoing).toBeVisible()
  await expect(results.getByRole('link')).toHaveCount(2)
  await incoming.click()
  const selected = page.locator('[data-search-target]')
  await expect(selected).toHaveText(/Dónde veo la factura/)
  await expect(selected).toBeFocused()
  await expect(selected).toBeInViewport()
  await expect(incoming).toHaveAttribute('aria-current', 'location')
  await outgoing.click()
  await expect(selected).toHaveText(/Te envié la factura/)
  await expect(selected).toBeInViewport()
  await expect(outgoing).toHaveAttribute('aria-current', 'location')
  expect(readCount()).toBe(0)
  expect(seen).toEqual(['search:factura:', 'search:factura:second', `target:${firstId}`, `target:${secondId}`])
  await page.getByRole('link', { name: 'Ver lo más reciente' }).click()
  await expect(selected).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Historial de mensajes' }).getByText('Lo más reciente')).toBeVisible()
})

test('al volver del resultado en móvil conserva la búsqueda', async ({ page }) => {
  await mockChat(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/inbox')
  const search = page.getByRole('searchbox', { name: 'Buscar mensajes' })
  await search.fill('factura')
  await page.getByRole('link', { name: /Dónde veo la factura/ }).click()
  await expect(page.locator('[data-search-target]')).toBeInViewport()
  await page.getByRole('link', { name: 'Volver a conversaciones' }).click()
  await expect(search).toHaveValue('factura')
  await expect(page.getByRole('link', { name: /Dónde veo la factura/ })).toBeVisible()
  await search.fill('sin coincidencias')
  await expect(page.getByText('No se encontraron mensajes.')).toBeVisible()
  await expect(page.getByRole('link', { name: /Dónde veo la factura/ })).toHaveCount(0)
})
