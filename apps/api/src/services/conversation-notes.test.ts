import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---------------------------------------------------------------------------
// Supabase query mock.
// ---------------------------------------------------------------------------

type Response = { data: unknown; error?: unknown }
type Op = { op: string; args: unknown[] }

class QueryMock {
  ops: Op[] = []
  payload: Response = { data: null, error: null }

  private record(op: string, args: unknown[]): this {
    this.ops.push({ op, args })
    return this
  }
  select(...args: unknown[]) { return this.record('select', args) }
  eq(col: string, val: unknown) { return this.record('eq', [col, val]) }
  in(col: string, vals: unknown) { return this.record('in', [col, vals]) }
  order(...args: unknown[]) { return this.record('order', args) }
  insert(rows: unknown) { return this.record('insert', [rows]) }
  maybeSingle(): Promise<Response> { return Promise.resolve(this.payload) }
  single(): Promise<Response> {
    const d = Array.isArray(this.payload.data) ? this.payload.data[0] : this.payload.data
    return Promise.resolve({ ...this.payload, data: d })
  }
  then<T>(onFulfilled: (v: Response) => T): Promise<T> {
    return Promise.resolve(this.payload).then(onFulfilled)
  }
}

const mockAdmin: any = {
  from: vi.fn((): QueryMock => new QueryMock()),
}

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => mockAdmin,
}))

const notes = await import('./conversation-notes')

beforeEach(() => {
  mockAdmin.from.mockReset()
})

function query(payload: Response): QueryMock {
  const q = new QueryMock()
  q.payload = payload
  return q
}

describe('listConversationNotes', () => {
  it('reads the notes of the conversation, newest first', async () => {
    const notesQ = query({
      data: [
        {
          id: 'n-2',
          conversation_id: 'c-1',
          body: 'segunda',
          created_at: '2026-02-02',
          author_id: 'u-2',
        },
        {
          id: 'n-1',
          conversation_id: 'c-1',
          body: 'primera',
          created_at: '2026-01-01',
          author_id: 'u-1',
        },
      ],
      error: null,
    })
    const profilesQ = query({
      data: [
        { id: 'u-1', display_name: 'Ana Ruiz' },
        { id: 'u-2', display_name: null },
      ],
      error: null,
    })
    mockAdmin.from.mockReturnValueOnce(notesQ).mockReturnValueOnce(profilesQ)

    const out = await notes.listConversationNotes('c-1')

    expect(mockAdmin.from).toHaveBeenCalledWith('notes')
    const eqCall = notesQ.ops.find((o) => o.op === 'eq')
    expect(eqCall!.args).toEqual(['conversation_id', 'c-1'])
    const orderCall = notesQ.ops.find((o) => o.op === 'order')
    expect(orderCall!.args).toEqual(['created_at', { ascending: false }])

    expect(out).toHaveLength(2)
    expect(out[0]!.id).toBe('n-2')
    expect(out[0]!.author).toEqual({ id: 'u-2', display_name: null })
    expect(out[1]!.author).toEqual({ id: 'u-1', display_name: 'Ana Ruiz' })
  })

  it('returns an empty list when the conversation has no notes', async () => {
    mockAdmin.from.mockReturnValueOnce(query({ data: [], error: null }))
    const out = await notes.listConversationNotes('c-1')
    expect(out).toEqual([])
    // No authors to resolve: the second round trip never happens.
    expect(mockAdmin.from).toHaveBeenCalledTimes(1)
  })

  it('throws when Supabase returns an error', async () => {
    mockAdmin.from.mockReturnValueOnce(query({ data: null, error: { message: 'denied' } }))
    await expect(notes.listConversationNotes('c-1')).rejects.toBeDefined()
  })
})

describe('createConversationNote', () => {
  it('writes the note in `notes` and never in `messages`', async () => {
    const insertQ = query({
      data: {
        id: 'n-9',
        conversation_id: 'c-1',
        body: 'la socia prefiere WhatsApp',
        created_at: '2026-03-03',
        author_id: 'u-1',
      },
      error: null,
    })
    const profilesQ = query({ data: [{ id: 'u-1', display_name: 'Ana Ruiz' }], error: null })
    mockAdmin.from.mockReturnValueOnce(insertQ).mockReturnValueOnce(profilesQ)

    const note = await notes.createConversationNote('c-1', '  la socia prefiere WhatsApp  ', 'u-1')

    const insertCall = insertQ.ops.find((o) => o.op === 'insert')
    expect(insertCall!.args[0]).toEqual({
      conversation_id: 'c-1',
      author_id: 'u-1',
      body: 'la socia prefiere WhatsApp',
    })

    // The mailbox of the annotations is `notes`. `messages` is WhatsApp and
    // this module must never write there.
    const tables = mockAdmin.from.mock.calls.map((c: unknown[]) => c[0])
    expect(tables).toContain('notes')
    expect(tables).not.toContain('messages')

    expect(note.id).toBe('n-9')
    expect(note.author).toEqual({ id: 'u-1', display_name: 'Ana Ruiz' })
  })

  it('throws when the insert fails', async () => {
    mockAdmin.from.mockReturnValueOnce(query({ data: null, error: { message: 'boom' } }))
    await expect(notes.createConversationNote('c-1', 'hola', 'u-1')).rejects.toBeDefined()
  })
})
