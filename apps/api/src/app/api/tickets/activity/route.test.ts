import { beforeEach, describe, expect, it, vi } from 'vitest'

const { permission, rpc } = vi.hoisted(() => ({ permission: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requirePermission: permission }))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ rpc }) }))

const { GET } = await import('./route')
const request = () => new Request('https://crm.test/api/tickets/activity?actor=externo&role=admin')

beforeEach(() => {
  vi.resetAllMocks()
  permission.mockResolvedValue({ user: { id: 'sesion', role_key: 'soporte' } })
})

describe('GET /api/tickets/activity', () => {
  it('requires ticket.read and forwards auth rejection without hitting the DB', async () => {
    permission.mockResolvedValue({ error: new Response(null, { status: 403 }) })
    expect((await GET(request())).status).toBe(403)
    expect(permission).toHaveBeenCalledWith(['ticket.read'], expect.any(Request))
    expect(rpc).not.toHaveBeenCalled()
  })

  it('uses only the session actor and returns no private content or values', async () => {
    rpc.mockResolvedValue({ data: [{
      id: 'reply:m1', ticket_id: 'ticket', ticket_name: 'Incidencia',
      actor_name: null, action: 'replied', created_at: '2026-12-10T01:00:00Z',
      body_plain: 'no enviar', to_value: 'no enviar',
    }], error: null })
    const response = await GET(request())
    expect(rpc).toHaveBeenCalledWith('recent_incident_activity', { p_actor: 'sesion' })
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect((await response.json()).data).toEqual([{
      id: 'reply:m1', ticket_id: 'ticket', ticket_name: 'Incidencia', actor_name: 'El sistema',
      action: 'replied', label: 'respondió en la incidencia', created_at: '2026-12-10T01:00:00Z',
    }])
  })

  it('returns safe empty and error responses', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null })
    expect(await (await GET(request())).json()).toEqual({ data: [] })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'internals' } })
    const result = await GET(request())
    expect(result.status).toBe(500)
    expect(await result.text()).not.toContain('internals')
  })
})
