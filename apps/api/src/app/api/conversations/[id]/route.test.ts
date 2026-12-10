import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * El cursor del refresco en vivo (`?since=`).
 *
 * El navegador refresca el chat abierto cada pocos segundos y solo quiere lo
 * nuevo. El cursor decide qué es "lo nuevo", así que un cursor mal leído
 * tiene que ser un `400` y no una reinterpretación silenciosa: un hilo
 * filtrado por una fecha reinterpretada mezclaría mensajes que no son del
 * chat, y eso se ve como si el cliente hablara de otra cosa.
 */

const mockRequireRole = vi.fn()
const mockGetDetail = vi.fn()
const mockMessagesAround = vi.fn()

vi.mock('@/lib/auth', () => ({
  requireUser: vi.fn(),
  requirePermission: (...args: unknown[]) => mockRequireRole(...args),
  requireAllPermissions: (...args: unknown[]) => mockRequireRole(...args),
  requireRole: (...args: unknown[]) => mockRequireRole(...args),
  getCurrentUser: vi.fn(),
}))

vi.mock('@/services/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/conversations')>()
  return {
    ...actual,
    getConversationDetail: (...args: unknown[]) => mockGetDetail(...args),
  }
})

vi.mock('@/services/conversation-search', () => ({
  getConversationMessagesAround: (...args: unknown[]) => mockMessagesAround(...args),
}))

type Response = { data: unknown; error?: unknown }

class QueryMock {
  payload: Response = { data: null, error: null }
  select() { return this }
  eq() { return this }
  order() { return this }
  limit() { return this }
  maybeSingle(): Promise<Response> { return Promise.resolve(this.payload) }
  then<T>(onFulfilled: (v: Response) => T): Promise<T> {
    return Promise.resolve(this.payload).then(onFulfilled)
  }
}

const mockAdmin: any = { from: vi.fn(() => new QueryMock()) }

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => mockAdmin,
}))

const { GET } = await import('./route')

const CONV = {
  id: 'conv-1',
  contact_id: 'c-1',
  assigned_agent_id: null,
  status: 'open',
  last_message_at: null,
  last_message_preview: null,
  unread_count: 0,
  created_at: '2026-12-01T00:00:00Z',
  assignment_version: 1,
}

beforeEach(() => {
  mockRequireRole.mockReset()
  mockGetDetail.mockReset()
  mockMessagesAround.mockReset()
  mockAdmin.from.mockReset()
  mockAdmin.from.mockImplementation(() => {
    const q = new QueryMock()
    q.payload = { data: CONV, error: null }
    return q
  })
  mockRequireRole.mockResolvedValue({
    user: { id: 'u-1', email: 'u@x', role: 'admin', role_key: 'admin', display_name: 'U', suspended_at: null, deleted_at: null },
  })
  mockGetDetail.mockResolvedValue({ conversation: CONV, messages: [] })
})

function pedir(query = '') {
  const request = new Request(`https://crm.test/api/conversations/conv-1${query}`)
  return GET(request, { params: Promise.resolve({ id: 'conv-1' }) })
}

describe('GET /api/conversations/:id — el cursor del refresco en vivo', () => {
  it('sin cursor pide el detalle entero', async () => {
    const res = await pedir()
    expect(res.status).toBe(200)
    expect(mockGetDetail).toHaveBeenCalledWith('conv-1', null)
  })

  it('con cursor válido pide solo lo posterior al cursor', async () => {
    const res = await pedir('?since=2026-12-04T01:47:31.984Z')
    expect(res.status).toBe(200)
    expect(mockGetDetail).toHaveBeenCalledWith('conv-1', '2026-12-04T01:47:31.984Z')
  })

  it('acepta el formato con desfase que devuelve la base', async () => {
    const res = await pedir('?since=2026-12-04T01:47:31.984%2B00:00')
    expect(res.status).toBe(200)
    expect(mockGetDetail).toHaveBeenCalledWith('conv-1', '2026-12-04T01:47:31.984+00:00')
  })

  it('un cursor ilegible es un 400 y no se toca la base', async () => {
    const res = await pedir('?since=ayer')
    expect(res.status).toBe(400)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('validation_failed')
    expect(mockGetDetail).not.toHaveBeenCalled()
  })

  it('el cursor no salta la comprobación de acceso', async () => {
    // Un agente sin permiso recibe 403 aunque traiga cursor: el cursor es una
    // optimización, no una puerta.
    mockRequireRole.mockResolvedValue({
      user: { id: 'u-2', email: 'u@x', role: 'soporte', role_key: 'soporte', display_name: 'U', suspended_at: null, deleted_at: null },
    })
    mockAdmin.from.mockImplementation(() => {
      const q = new QueryMock()
      q.payload = { data: { ...CONV, assigned_agent_id: 'otro' }, error: null }
      return q
    })

    const res = await pedir('?since=2026-12-04T01:47:31.984Z')
    expect(res.status).toBe(403)
    expect(mockGetDetail).not.toHaveBeenCalled()
    const anchor = 'aaaaaaa1-0000-4000-8000-000000000000'
    expect((await pedir(`?message=${anchor}`)).status).toBe(403)
    expect(mockMessagesAround).not.toHaveBeenCalled()
  })
})

describe('GET /api/conversations/:id — un mensaje hallado por búsqueda', () => {
  const anchor = 'aaaaaaa1-0000-4000-8000-000000000000'

  it('usa la ventana alrededor del mensaje en vez del cursor en vivo', async () => {
    const messages = [{ id: anchor, body: 'Texto del contexto' }]
    mockMessagesAround.mockResolvedValue(messages)
    mockGetDetail.mockResolvedValue({ conversation: CONV, messages })
    const response = await pedir(`?message=${anchor}`)
    expect(response.status).toBe(200)
    expect((await response.json()).data.messages).toEqual(messages)
    expect(mockMessagesAround).toHaveBeenCalledWith(expect.objectContaining({ id: 'u-1' }), 'conv-1', anchor)
    expect(mockGetDetail).toHaveBeenCalledWith('conv-1', null, messages)
  })

  it('rechaza un id inválido y no combina un mensaje con el cursor en vivo', async () => {
    expect((await pedir('?message=ayer')).status).toBe(400)
    expect((await pedir(`?message=${anchor}&since=2026-12-01T00:00:00Z`)).status).toBe(400)
    expect(mockMessagesAround).not.toHaveBeenCalled()
    expect(mockGetDetail).not.toHaveBeenCalled()
  })
})
