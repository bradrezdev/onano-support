import { beforeEach, describe, expect, it, vi } from 'vitest'

const { permission, from } = vi.hoisted(() => ({ permission: vi.fn(), from: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requirePermission: permission }))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ from }) }))

const { GET: list } = await import('./route')
const { GET: search } = await import('./search/route')
const url = (path: string) => new Request(`https://crm.test/api/tickets${path}`)

function dbQuery(data: unknown) {
  const response = Promise.resolve({ data, error: null })
  const builder = {
    select: vi.fn((..._args: unknown[]) => builder),
    order: vi.fn((..._args: unknown[]) => builder),
    range: vi.fn((..._args: unknown[]) => builder),
    limit: vi.fn((..._args: unknown[]) => builder),
    or: vi.fn((..._args: unknown[]) => builder),
    eq: vi.fn((..._args: unknown[]) => builder),
    is: vi.fn((..._args: unknown[]) => builder),
    not: vi.fn((..._args: unknown[]) => builder),
    neq: vi.fn((..._args: unknown[]) => builder),
    lt: vi.fn((..._args: unknown[]) => builder),
    then: response.then.bind(response),
  }
  return builder
}

const related = {
  id: 'coherent',
  category_id: 'cat-1',
  theme_id: 'theme-1',
  flow_id: 'stage-1',
  assigned_to: 'viewer',
  priority: 'urgent',
  due_at: '2026-12-12T00:00:00Z',
  is_major: true,
  category: { name: 'Envíos' },
  project: { name: 'Pedidos' },
  stage: { name: 'Por preparar', theme_id: 'theme-1' },
  assignee: [{ display_name: 'Soporte' }],
}

const flat = {
  id: 'coherent',
  category_id: 'cat-1',
  theme_id: 'theme-1',
  flow_id: 'stage-1',
  assigned_to: 'viewer',
  priority: 'urgent',
  due_at: '2026-12-12T00:00:00Z',
  is_major: true,
  category_name: 'Envíos',
  project_name: 'Pedidos',
  stage_name: 'Por preparar',
  assigned_name: 'Soporte',
}

const otherProjectStage = {
  ...related, id: 'legacy', flow_id: 'stage-2', stage: { name: 'No corresponde', theme_id: 'theme-2' },
}
const noReferences = {
  ...related, id: 'nulls', assigned_to: null, theme_id: null, flow_id: null,
  category: null, project: [], stage: null, assignee: null,
}

beforeEach(() => {
  vi.resetAllMocks()
  permission.mockResolvedValue({ user: { id: 'viewer' } })
})

describe('Metadatos de lista y búsqueda de incidencias', () => {
  it('conserva los permisos tanto en lista como en búsqueda', async () => {
    permission.mockResolvedValue({ error: new Response(null, { status: 403 }) })
    expect((await list(url(''))).status).toBe(403)
    expect((await search(url('/search?q=pedido'))).status).toBe(403)
    expect(permission).toHaveBeenCalledTimes(2)
    expect(permission).toHaveBeenCalledWith(['ticket.read'], expect.any(Request))
    expect(from).not.toHaveBeenCalled()
  })

  it('hace un solo read de lista con referencias opcionales y mantiene paginación y filtros', async () => {
    const query = dbQuery([related, otherProjectStage, noReferences])
    from.mockReturnValue(query)
    const response = await list(url('?page=2&limit=10&assigned_to=me&status=open&category_id=cat-1&theme_id=theme-1&flow_id=stage-1'))
    expect(response.status).toBe(200)
    expect(from.mock.calls).toEqual([['tickets']])
    expect(query.range).toHaveBeenCalledWith(10, 19)
    expect(query.is).toHaveBeenCalledWith('deleted_at', null)
    expect(query.eq.mock.calls).toEqual([
      ['assigned_to', 'viewer'], ['status', 'open'], ['category_id', 'cat-1'],
      ['theme_id', 'theme-1'], ['flow_id', 'stage-1'],
    ])
    expect(query.select.mock.calls[0]?.[0]).toContain('assignee:profiles!tickets_assigned_to_fkey(display_name)')
    const data = (await response.json()).data
    expect(data).toEqual([
      flat,
      { ...flat, id: 'legacy', flow_id: 'stage-2', stage_name: null },
      {
        ...flat, id: 'nulls', assigned_to: null, theme_id: null, flow_id: null,
        category_name: null, project_name: null, stage_name: null, assigned_name: null,
      },
    ])
  })

  it('enriquece la búsqueda en su misma consulta y conserva el contacto y su criterio de búsqueda', async () => {
    const contacts = dbQuery([{ id: 'cli-1' }])
    const tickets = dbQuery([{ ...related, contact: [{ email: 'correo@example.test', name: 'Cliente', country: 'MX' }] }])
    from.mockReturnValueOnce(contacts).mockReturnValueOnce(tickets)
    const res = await search(url('/search?q=pedido&limit=8'))
    expect(res.status).toBe(200)
    expect(from.mock.calls).toEqual([['contacts'], ['tickets']])
    expect(contacts.limit).toHaveBeenCalledWith(8)
    expect(tickets.limit).toHaveBeenCalledWith(8)
    expect(tickets.or).toHaveBeenCalledWith('name.ilike.%pedido%,contact_id.in.(cli-1)')
    expect(tickets.select.mock.calls[0]?.[0]).toContain('contact:contacts(email, name, country)')
    expect((await res.json()).data).toEqual([{
      ...flat, contact_email: 'correo@example.test', contact_name: 'Cliente', contact_country: 'MX',
    }])
  })
})
