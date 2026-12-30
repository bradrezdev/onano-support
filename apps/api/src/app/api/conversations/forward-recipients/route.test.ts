import { describe, expect, it, vi, beforeEach } from 'vitest'
const mock = vi.hoisted(() => ({ auth: vi.fn(), query: { select: vi.fn(), neq: vi.fn(), not: vi.fn(), is: vi.fn(), order: vi.fn(), limit: vi.fn(), eq: vi.fn(), or: vi.fn() } }))
vi.mock('@/lib/auth', () => ({ requireAllPermissions: mock.auth }))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ from: () => mock.query }) }))
import { GET } from './route'
const request = (q = '') => new Request('https://crm.test/api/conversations/forward-recipients?q=' + encodeURIComponent(q))
beforeEach(() => {
  vi.resetAllMocks()
  mock.auth.mockResolvedValue({ user: { id: 'my-id', role: 'soporte' } })
  for (const fn of Object.values(mock.query)) fn.mockReturnValue(mock.query)
})
describe('búsqueda de destinatarios', () => {
  it('filtra antes del límite y no lista conversaciones cerradas, sin asignar o ajenas', async () => {
    const response = await GET(request('Cliente,otro'))
    expect(response.status).toBe(200)
    expect(mock.query.neq).toHaveBeenCalledWith('status', 'closed')
    expect(mock.query.not).toHaveBeenCalledWith('assigned_agent_id', 'is', null)
    expect(mock.query.eq).toHaveBeenCalledWith('assigned_agent_id', 'my-id')
    expect(mock.query.or).toHaveBeenCalledWith('name.ilike.%Clienteotro%,whatsapp_number.ilike.%Clienteotro%', { referencedTable: 'contact' })
  })
  it('el supervisor puede ver destinatarios asignados del equipo', async () => {
    mock.auth.mockResolvedValue({ user: { id: 'my-id', role: 'supervisor' } })
    const response = await GET(request('+52 555 111 1111'))
    expect(response.status).toBe(200)
    expect(mock.query.eq).not.toHaveBeenCalled()
    expect(mock.query.or).toHaveBeenCalledWith('name.ilike.%+52 555 111 1111%,whatsapp_number.ilike.%525551111111%', { referencedTable: 'contact' })
  })
})
