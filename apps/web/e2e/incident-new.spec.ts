import { expect, test, type Page } from '@playwright/test'

const original = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Cliente del enlace',
  whatsapp_number: '+525550001234',
  email: null,
}
const found = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Cliente de la búsqueda',
  whatsapp_number: '+525550002345',
  email: null,
}
const created = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Cliente recién registrado',
  whatsapp_number: '+525550003456',
  email: null,
}
const category = { id: 'cat-1', name: 'Envíos', children: [] }
const ticketId = '44444444-4444-4444-8444-444444444444'

async function interceptForm(page: Page, canAssign: boolean, failFirstSave = false) {
  const ticketWrites: unknown[] = []
  const contactsWrites: unknown[] = []
  const contactQueries: string[] = []
  let assigneeReads = 0
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const req = route.request()
    const { pathname, searchParams } = new URL(req.url())
    const reply = (data: unknown, status = 200) => route.fulfill({ json: { data }, status })

    if (pathname === '/api/me') return reply({
      id: 'operator',
      email: 'operator@example.test',
      display_name: 'Persona de prueba',
      role: canAssign ? 'admin' : 'soporte',
      role_key: canAssign ? 'admin' : 'soporte',
      permissions: [
        'ticket.read', 'ticket.create', 'contact.read', 'contact.create', 'conversation.read',
        ...(canAssign ? ['ticket.assign'] : []),
      ],
    })

    if (pathname === `/api/contacts/${original.id}`) return reply(original)
    if (pathname === '/api/contacts') {
      if (req.method() === 'POST') {
        contactsWrites.push(req.postDataJSON())
        return reply(created, 201)
      }
      const search = searchParams.get('q') ?? ''
      contactQueries.push(search)
      return reply(search === 'Cliente de la búsqueda' ? [found] : [])
    }
    if (pathname === '/api/categories') return reply([category])
    if (pathname === '/api/users/assignable') {
      assigneeReads++
      return reply([{ id: 'responsable', display_name: 'Agente de prueba', role_key: 'soporte' }])
    }
    if (pathname === '/api/themes') return reply([
      { id: 'one', name: 'Envíos nacionales', flows: [{ id: 'one-first', name: 'Contactar paquetería' }] },
      { id: 'two', name: 'Envíos internacionales', flows: [{ id: 'two-first', name: 'Verificar aduana' }] },
    ])
    if (pathname === '/api/tickets' && req.method() === 'POST') {
      ticketWrites.push(req.postDataJSON())
      if (failFirstSave && ticketWrites.length === 1) return route.fulfill({ status: 500, json: { code: 'db_error' } })
      return reply({ id: ticketId }, 201)
    }
    if (pathname === `/api/tickets/${ticketId}`) return reply({
      id: ticketId,
      name: 'Falta un producto',
      status: 'open',
      priority: 'normal',
      description: { type: 'doc', content: [] },
      created_at: '2026-12-01T14:00:00.000Z',
      updated_at: '2026-12-01T14:00:00.000Z',
    })
    if (pathname === `/api/tickets/${ticketId}/context`) return reply({})
    return reply([])
  })

  return { ticketWrites, contactsWrites, contactQueries, assigneeReads: () => assigneeReads }
}

async function fillCase(page: Page) {
  await page.getByLabel('Título').fill('Falta un producto')
  await page.getByLabel('Categoría', { exact: true }).selectOption(category.id)
}

test('preserves the customer from its record, validates description and resets phase when project changes', async ({ page }) => {
  const api = await interceptForm(page, true)
  await page.goto(`/incidencias/nueva?contact_id=${original.id}`)
  await expect(page.getByRole('heading', { name: 'Nueva incidencia' })).toBeVisible()
  await expect(page.getByText(original.name, { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Cancelar' })).toHaveAttribute('href', `/contacts/${original.id}`)

  await fillCase(page)
  await page.getByRole('button', { name: 'Crear incidencia' }).click()
  await expect(page.locator('form').getByRole('alert')).toHaveText('Describe qué pasó y qué necesita el cliente.')
  await expect(page.getByLabel('Descripción', { exact: true })).toBeFocused()
  expect(api.ticketWrites).toHaveLength(0)

  await page.getByLabel('Descripción', { exact: true }).fill('El paquete llegó incompleto.\nRevisar la orden 019.')
  await page.getByLabel('Asignar a', { exact: true }).selectOption('responsable')
  await page.getByLabel('Proyecto', { exact: true }).selectOption('one')
  await page.getByLabel('Fase', { exact: true }).selectOption('one-first')
  await page.getByLabel('Proyecto', { exact: true }).selectOption('two')
  await expect(page.getByLabel('Fase', { exact: true })).toHaveValue('')
  await expect(page.getByRole('option', { name: 'Contactar paquetería' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Crear incidencia' }).click()
  await expect(page).toHaveURL(new RegExp(`/incidencias/${ticketId}$`))
  expect(api.ticketWrites).toEqual([{
    name: 'Falta un producto',
    description: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'El paquete llegó incompleto.' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Revisar la orden 019.' }] },
      ],
    },
    contact_id: original.id,
    category_id: category.id,
    assigned_to: 'responsable',
    theme_id: 'two',
    flow_id: null,
  }])
})

test('finds existing customers and allows inline creation without losing the draft on mobile', async ({ page }) => {
  const api = await interceptForm(page, false, true)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/incidencias/nueva')
  await fillCase(page)
  await page.getByLabel('Descripción', { exact: true }).fill('Confirmar qué producto falta.')

  await page.getByRole('searchbox', { name: 'Buscar cliente' }).fill('Cliente de la búsqueda')
  await page.getByRole('button', { name: new RegExp(found.name) }).click()
  expect(api.contactQueries).toContain('Cliente de la búsqueda')
  await expect(page.getByText(found.name, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Cambiar' }).click()
  await page.getByRole('searchbox', { name: 'Buscar cliente' }).fill(created.whatsapp_number)
  await page.getByRole('button', { name: 'Crear cliente' }).click()
  await expect(page.getByLabel('WhatsApp', { exact: true })).toHaveValue(created.whatsapp_number)
  await page.getByLabel('Nombre completo', { exact: true }).fill(created.name)
  await page.getByRole('button', { name: 'Guardar y seleccionar' }).click()
  await expect(page.getByText(created.name, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Título')).toHaveValue('Falta un producto')
  await expect(page.getByLabel('Descripción', { exact: true })).toHaveValue('Confirmar qué producto falta.')
  await expect(page.getByLabel('Asignar a')).toHaveCount(0)
  expect(api.assigneeReads()).toBe(0)
  expect(api.contactsWrites).toEqual([{ whatsapp_number: created.whatsapp_number, name: created.name }])

  await page.getByRole('button', { name: 'Crear incidencia' }).click()
  await expect(page.locator('form').getByRole('alert')).toContainText('No se pudo crear la incidencia.')
  await expect(page.getByText(created.name, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Descripción', { exact: true })).toHaveValue('Confirmar qué producto falta.')
  await page.getByRole('button', { name: 'Crear incidencia' }).click()
  await expect(page).toHaveURL(new RegExp(`/incidencias/${ticketId}$`))
  expect(api.ticketWrites).toHaveLength(2)
  expect(api.ticketWrites[1]).toEqual(api.ticketWrites[0])
  expect(api.ticketWrites[1]).toMatchObject({ contact_id: created.id, assigned_to: null })
})
