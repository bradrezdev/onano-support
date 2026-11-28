import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

const mockRequireAll = vi.fn()
const mockListLinked = vi.fn()
const mockOpenIncident = vi.fn()
const mockFindConversation = vi.fn()

vi.mock('@/lib/auth', () => ({
  requireUser: vi.fn(),
  requirePermission: (...args: unknown[]) => mockRequireAll(...args),
  requireAllPermissions: (...args: unknown[]) => mockRequireAll(...args),
  requireRole: (...args: unknown[]) => mockRequireAll(...args),
  getCurrentUser: vi.fn(),
}))

vi.mock('@/services/conversation-links', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/conversation-links')>()
  return {
    ...actual,
    listLinkedTickets: (...args: unknown[]) => mockListLinked(...args),
  }
})

vi.mock('@/services/conversation-incidents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/conversation-incidents')>()
  return {
    ...actual,
    openConversationIncident: (...args: unknown[]) => mockOpenIncident(...args),
  }
})

vi.mock('@/services/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/conversations')>()
  return {
    ...actual,
    findConversationOrThrow: (...args: unknown[]) => mockFindConversation(...args),
  }
})

const { GET, POST } = await import('./route')

beforeEach(() => {
  mockRequireAll.mockReset()
  mockListLinked.mockReset()
  mockOpenIncident.mockReset()
  mockFindConversation.mockReset()
})

type Role = 'admin' | 'supervisor' | 'soporte'

function okAuth(role: Role = 'soporte', id = 'u-1') {
  mockRequireAll.mockResolvedValue({
    user: {
      id,
      email: `${id}@x`,
      role,
      role_key: role,
      permissions: ['conversation.read', 'ticket.read', 'ticket.create'],
      display_name: 'Ana Ruiz',
      suspended_at: null,
      deleted_at: null,
    },
  })
}

function denyAuth(status: number, code: string, message: string) {
  mockRequireAll.mockResolvedValue({
    error: NextResponse.json({ code, error: code, message }, { status }),
  })
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

function getReq() {
  return new Request('http://x/api/conversations/c-1/incidents')
}

function postReq(body: unknown) {
  return new Request('http://x/api/conversations/c-1/incidents', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
}

const CONVERSATION = {
  id: 'c-1',
  contact_id: 'co-1',
  assigned_agent_id: 'u-1',
  status: 'open',
  last_message_at: null,
  last_message_preview: null,
  unread_count: 0,
  created_at: '2026-01-01',
  assignment_version: 1,
}

const TICKET_ID = '3f0a1c2e-1111-4222-8333-444455556666'
const CATEGORY_ID = '8f1b0c3a-1111-4222-8333-444455556666'

const VALID_BODY = {
  id: TICKET_ID,
  name: 'Pedido sin guía de rastreo',
  category_id: CATEGORY_ID,
  description: 'La guía nunca llegó al cliente.',
}

describe('GET /api/conversations/[id]/incidents — auth', () => {
  it('returns 401 when unauthorized', async () => {
    denyAuth(401, 'unauthorized', 'Not signed in')
    const res = await GET(getReq(), ctx('c-1'))
    expect(res.status).toBe(401)
    expect(mockListLinked).not.toHaveBeenCalled()
  })

  it('returns 403 when the caller does not own the conversation', async () => {
    okAuth('soporte', 'u-9')
    mockFindConversation.mockResolvedValue({ ...CONVERSATION, assigned_agent_id: 'u-1' })

    const res = await GET(getReq(), ctx('c-1'))

    expect(res.status).toBe(403)
    expect(mockListLinked).not.toHaveBeenCalled()
  })

  it('returns the linked tickets with 200', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockListLinked.mockResolvedValue([
      {
        id: 't-1',
        name: 'Pedido sin guía de rastreo',
        status: 'in_progress',
        assigned_to: null,
        updated_at: '2026-01-01',
        description_plain: 'La guía nunca llegó.',
      },
    ])

    const res = await GET(getReq(), ctx('c-1'))

    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ id: string; description_plain: string }> }
    expect(body.data[0]!.id).toBe('t-1')
    expect(body.data[0]!.description_plain).toBe('La guía nunca llegó.')
  })

  it('returns 500 db_error when the service throws', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockListLinked.mockRejectedValue(new Error('db down'))

    const res = await GET(getReq(), ctx('c-1'))

    expect(res.status).toBe(500)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('db_error')
  })
})

describe('POST /api/conversations/[id]/incidents — validation', () => {
  it('returns 400 validation_failed when the name is missing', async () => {
    okAuth()
    const res = await POST(postReq({ ...VALID_BODY, name: '' }), ctx('c-1'))
    expect(res.status).toBe(400)
    expect(mockOpenIncident).not.toHaveBeenCalled()
  })

  it('returns 400 validation_failed when the description is missing', async () => {
    okAuth()
    const res = await POST(postReq({ ...VALID_BODY, description: '' }), ctx('c-1'))
    expect(res.status).toBe(400)
    expect(mockOpenIncident).not.toHaveBeenCalled()
  })

  it('returns 400 validation_failed when the category is not a uuid', async () => {
    okAuth()
    const res = await POST(postReq({ ...VALID_BODY, category_id: 'nope' }), ctx('c-1'))
    expect(res.status).toBe(400)
    expect(mockOpenIncident).not.toHaveBeenCalled()
  })

  it('returns 400 validation_failed when the ticket id is missing', async () => {
    okAuth()
    const { id: _ignored, ...withoutId } = VALID_BODY
    const res = await POST(postReq(withoutId), ctx('c-1'))
    expect(res.status).toBe(400)
    expect(mockOpenIncident).not.toHaveBeenCalled()
  })
})

describe('POST /api/conversations/[id]/incidents — happy path', () => {
  it('opens the incident for the conversation and returns it', async () => {
    okAuth('soporte', 'u-1')
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockOpenIncident.mockResolvedValue({
      id: TICKET_ID,
      name: 'Pedido sin guía de rastreo',
      status: 'open',
      assigned_to: null,
      description_plain: 'La guía nunca llegó al cliente.',
      updated_at: '2026-03-03',
    })

    const res = await POST(postReq(VALID_BODY), ctx('c-1'))

    expect(res.status).toBe(201)
    const body = (await res.json()) as { data: { id: string; status: string } }
    expect(body.data.id).toBe(TICKET_ID)
    expect(body.data.status).toBe('open')

    // The id chosen by the client travels to the service: it is the key that
    // makes a retry return THIS incident and not a second one.
    expect(mockOpenIncident).toHaveBeenCalledWith({
      conversation_id: 'c-1',
      actor_id: 'u-1',
      ticket_id: TICKET_ID,
      category_id: CATEGORY_ID,
      name: 'Pedido sin guía de rastreo',
      description: 'La guía nunca llegó al cliente.',
      theme_id: null,
      flow_id: null,
    })
  })

  it('returns 403 when the caller does not own the conversation', async () => {
    okAuth('soporte', 'u-9')
    mockFindConversation.mockResolvedValue({ ...CONVERSATION, assigned_agent_id: 'u-1' })

    const res = await POST(postReq(VALID_BODY), ctx('c-1'))

    expect(res.status).toBe(403)
    expect(mockOpenIncident).not.toHaveBeenCalled()
  })

  it('maps the error of the service to its declared status', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    const { IncidentError } = await import('@/services/conversation-incidents')
    mockOpenIncident.mockRejectedValue(
      new IncidentError('ticket_id_conflict', 'Ese identificador ya pertenece a otra incidencia', 409),
    )

    const res = await POST(postReq(VALID_BODY), ctx('c-1'))

    expect(res.status).toBe(409)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('ticket_id_conflict')
  })

  it('returns 500 db_error when something unexpected throws', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockOpenIncident.mockRejectedValue(new Error('db down'))

    const res = await POST(postReq(VALID_BODY), ctx('c-1'))

    expect(res.status).toBe(500)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('db_error')
  })
})
