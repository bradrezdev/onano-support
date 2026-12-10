import { beforeEach, describe, expect, it, vi } from 'vitest'

const { permission, rpc } = vi.hoisted(() => ({ permission: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requirePermission: permission }))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ rpc }) }))

const { GET, PATCH } = await import('./route')
const id = 'aaaaaaa1-0000-4000-8000-000000000000'
const supervisor = 'aaaaaaa2-0000-4000-8000-000000000000'
const url = `https://crm.test/api/users/${id}/supervisor`
const context = { params: Promise.resolve({ id }) }

const patch = (value: unknown) => PATCH(new Request(url, {
  method: 'PATCH', body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' },
}), context)

beforeEach(() => {
  vi.resetAllMocks()
  permission.mockResolvedValue({ user: { id: 'sesion', role_key: 'admin' } })
  rpc.mockResolvedValue({ data: null, error: null })
})

describe('GET/PATCH /api/users/:id/supervisor', () => {
  it('does not let a custom or non-admin role self-grant membership, even with account permissions', async () => {
    for (const role_key of ['soporte', 'supervisor', 'custom']) {
      permission.mockResolvedValue({ user: { id: 'sesion', role_key, role: 'admin' } })
      expect((await GET(new Request(url), context)).status).toBe(403)
      expect((await patch({ supervisor_id: supervisor })).status).toBe(403)
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('uses the correct account permissions and session actor to read, set and clear', async () => {
    expect(await (await GET(new Request(url), context)).json()).toEqual({ data: { supervisor_id: null } })
    expect(permission).toHaveBeenLastCalledWith(['admin.viewAccounts'], expect.any(Request))
    expect(rpc).toHaveBeenLastCalledWith('support_supervisor_for', { p_actor: 'sesion', p_support: id })
    rpc.mockResolvedValueOnce({ data: supervisor, error: null })
    expect(await (await patch({ supervisor_id: supervisor, p_actor: 'otro' })).json()).toEqual({ data: { supervisor_id: supervisor } })
    expect(permission).toHaveBeenLastCalledWith(['admin.assignRole'], expect.any(Request))
    expect(rpc).toHaveBeenLastCalledWith('set_support_supervisor', { p_actor: 'sesion', p_support: id, p_supervisor: supervisor })
    expect(await (await patch({ supervisor_id: null })).json()).toEqual({ data: { supervisor_id: null } })
    expect(rpc).toHaveBeenLastCalledWith('set_support_supervisor', { p_actor: 'sesion', p_support: id, p_supervisor: null })
  })

  it('validates ids before querying and supplies specific safe error codes', async () => {
    expect((await patch({ supervisor_id: 'abc' })).status).toBe(400)
    expect((await patch({})).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValueOnce({ error: { code: 'C0032' } })
    const invalid = await patch({ supervisor_id: supervisor })
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).code).toBe('invalid_supervisor')
  })
})
