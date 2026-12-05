import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), overview: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requirePermission: mocks.auth }))
vi.mock('@/services/admin-overview', () => ({ getStaffOverview: mocks.overview }))

const request = new Request('http://localhost/api/admin/overview')

beforeEach(() => vi.resetAllMocks())

describe('GET /api/admin/overview', () => {
  it('requires account-view permission before reading the counts', async () => {
    mocks.auth.mockResolvedValue({ error: new Response(null, { status: 403 }) })
    expect((await GET(request)).status).toBe(403)
    expect(mocks.auth).toHaveBeenCalledWith(['admin.viewAccounts'], request)
    expect(mocks.overview).not.toHaveBeenCalled()
  })

  it('returns only the staff counts', async () => {
    mocks.auth.mockResolvedValue({ user: { id: 'admin' } })
    mocks.overview.mockResolvedValue({ supervisors: 2, support: 5 })
    expect(await (await GET(request)).json()).toEqual({ data: { supervisors: 2, support: 5 } })
  })
})
