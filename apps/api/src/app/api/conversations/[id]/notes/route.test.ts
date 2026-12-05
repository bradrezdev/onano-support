import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

const mockRequirePermission = vi.fn()
const mockListNotes = vi.fn()
const mockCreateNote = vi.fn()
const mockFindConversation = vi.fn()

vi.mock('@/lib/auth', () => ({
  requireUser: vi.fn(),
  requirePermission: (...args: unknown[]) => mockRequirePermission(...args),
  requireAllPermissions: (...args: unknown[]) => mockRequirePermission(...args),
  requireRole: (...args: unknown[]) => mockRequirePermission(...args),
  getCurrentUser: vi.fn(),
}))

vi.mock('@/services/conversation-notes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/conversation-notes')>()
  return {
    ...actual,
    listConversationNotes: (...args: unknown[]) => mockListNotes(...args),
    createConversationNote: (...args: unknown[]) => mockCreateNote(...args),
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
  mockRequirePermission.mockReset()
  mockListNotes.mockReset()
  mockCreateNote.mockReset()
  mockFindConversation.mockReset()
})

type Role = 'admin' | 'supervisor' | 'soporte'

function okAuth(role: Role = 'soporte', id = 'u-1') {
  mockRequirePermission.mockResolvedValue({
    user: {
      id,
      email: `${id}@x`,
      role,
      role_key: role,
      permissions: ['conversation.read', 'conversation.assign'],
      display_name: 'Ana Ruiz',
      suspended_at: null,
      deleted_at: null,
    },
  })
}

function denyAuth(status: number, code: string, message: string) {
  mockRequirePermission.mockResolvedValue({
    error: NextResponse.json({ code, error: code, message }, { status }),
  })
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

function getReq() {
  return new Request('http://x/api/conversations/c-1/notes')
}

function postReq(body: unknown) {
  return new Request('http://x/api/conversations/c-1/notes', {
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

describe('GET /api/conversations/[id]/notes — auth', () => {
  it('returns 401 when unauthorized', async () => {
    denyAuth(401, 'unauthorized', 'Not signed in')
    const res = await GET(getReq(), ctx('c-1'))
    expect(res.status).toBe(401)
    expect(mockListNotes).not.toHaveBeenCalled()
  })

  it.each(['u-1', null])('returns 403 to another agent when the holder is %s', async (holder) => {
    okAuth('soporte', 'u-9')
    mockFindConversation.mockResolvedValue({ ...CONVERSATION, assigned_agent_id: holder })

    const res = await GET(getReq(), ctx('c-1'))

    expect(res.status).toBe(403)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('forbidden')
    expect(mockListNotes).not.toHaveBeenCalled()
  })

  it('lets admin and supervisor read the notes of any conversation', async () => {
    for (const role of ['admin', 'supervisor'] as const) {
      mockRequirePermission.mockReset()
      mockListNotes.mockReset()
      okAuth(role, 'u-9')
      mockFindConversation.mockResolvedValue({ ...CONVERSATION, assigned_agent_id: 'u-1' })
      mockListNotes.mockResolvedValue([])

      const res = await GET(getReq(), ctx('c-1'))

      expect(res.status).toBe(200)
      expect(mockListNotes).toHaveBeenCalledWith('c-1')
    }
  })
})

describe('GET /api/conversations/[id]/notes — happy path', () => {
  it('returns the notes with 200', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockListNotes.mockResolvedValue([
      {
        id: 'n-1',
        conversation_id: 'c-1',
        body: 'la socia prefiere WhatsApp',
        created_at: '2026-01-01',
        author: { id: 'u-1', display_name: 'Ana Ruiz' },
      },
    ])

    const res = await GET(getReq(), ctx('c-1'))

    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ id: string; body: string }> }
    expect(body.data[0]!.id).toBe('n-1')
    expect(body.data[0]!.body).toBe('la socia prefiere WhatsApp')
  })

  it('returns 500 db_error when the service throws', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockListNotes.mockRejectedValue(new Error('db down'))

    const res = await GET(getReq(), ctx('c-1'))

    expect(res.status).toBe(500)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('db_error')
  })
})

describe('POST /api/conversations/[id]/notes — validation', () => {
  it('returns 400 validation_failed for an empty note', async () => {
    okAuth()
    const res = await POST(postReq({ body: '   ' }), ctx('c-1'))
    expect(res.status).toBe(400)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('validation_failed')
    expect(mockCreateNote).not.toHaveBeenCalled()
  })

  it('returns 400 validation_failed when the body is missing', async () => {
    okAuth()
    const res = await POST(postReq({}), ctx('c-1'))
    expect(res.status).toBe(400)
    expect(mockCreateNote).not.toHaveBeenCalled()
  })
})

describe('POST /api/conversations/[id]/notes — writing', () => {
  it('returns 201 with the created note', async () => {
    okAuth('soporte', 'u-1')
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockCreateNote.mockResolvedValue({
      id: 'n-1',
      conversation_id: 'c-1',
      body: 'la socia prefiere WhatsApp',
      created_at: '2026-01-01',
      author: { id: 'u-1', display_name: 'Ana Ruiz' },
    })

    const res = await POST(postReq({ body: 'la socia prefiere WhatsApp' }), ctx('c-1'))

    expect(res.status).toBe(201)
    const body = (await res.json()) as { data: { id: string } }
    expect(body.data.id).toBe('n-1')
    expect(mockCreateNote).toHaveBeenCalledWith('c-1', 'la socia prefiere WhatsApp', 'u-1')
  })

  it('returns 409 when the conversation has no holder yet', async () => {
    okAuth('soporte', 'u-1')
    mockFindConversation.mockResolvedValue({ ...CONVERSATION, assigned_agent_id: null })

    const res = await POST(postReq({ body: 'hola' }), ctx('c-1'))

    expect(res.status).toBe(409)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('conversation_unassigned')
    expect(mockCreateNote).not.toHaveBeenCalled()
  })

  it('returns 403 when the conversation belongs to somebody else', async () => {
    okAuth('soporte', 'u-9')
    mockFindConversation.mockResolvedValue({ ...CONVERSATION, assigned_agent_id: 'u-1' })

    const res = await POST(postReq({ body: 'hola' }), ctx('c-1'))

    expect(res.status).toBe(403)
    expect(mockCreateNote).not.toHaveBeenCalled()
  })

  it('returns 500 db_error when the service throws', async () => {
    okAuth()
    mockFindConversation.mockResolvedValue(CONVERSATION)
    mockCreateNote.mockRejectedValue(new Error('db down'))

    const res = await POST(postReq({ body: 'hola' }), ctx('c-1'))

    expect(res.status).toBe(500)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe('db_error')
  })
})
