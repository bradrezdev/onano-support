import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---------------------------------------------------------------------------
// Supabase query mock (mirrors tickets.test.ts).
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
  neq(col: string, val: unknown) { return this.record('neq', [col, val]) }
  or(filter: string) { return this.record('or', [filter]) }
  is(col: string, val: unknown) { return this.record('is', [col, val]) }
  not(col: string, op: string, val: unknown) { return this.record('not', [col, op, val]) }
  in(col: string, vals: unknown[]) { return this.record('in', [col, vals]) }
  insert(rows: unknown) { return this.record('insert', [rows]) }
  update(rows: unknown) { return this.record('update', [rows]) }
  delete() { return this }
  order() { return this }
  range() { return this }
  limit() { return this }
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
  rpc: vi.fn(),
}

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => mockAdmin,
}))

const conversations = await import('./conversations')

beforeEach(() => {
  mockAdmin.from.mockReset()
  mockAdmin.rpc.mockReset()
})

function setNextRpc(payload: Response) {
  mockAdmin.rpc.mockReturnValueOnce(Promise.resolve(payload))
}

function setNextFrom(payload: Response): QueryMock {
  const q = new QueryMock()
  q.payload = payload
  mockAdmin.from.mockReturnValueOnce(q)
  return q
}

// ---------------------------------------------------------------------------
// W2 — canAccessConversation
// ---------------------------------------------------------------------------

describe('canAccessConversation (W2)', () => {
  const admin = { id: 'admin-1', role: 'admin' as const }
  const supervisor = { id: 'sup-1', role: 'supervisor' as const }
  const soporte = { id: 'sop-1', role: 'soporte' as const }

  it('admin reads any conversation, assigned or not', () => {
    expect(conversations.canAccessConversation(admin, { assigned_agent_id: null })).toBe(true)
    expect(conversations.canAccessConversation(admin, { assigned_agent_id: 'sop-9' })).toBe(true)
  })

  it('supervisor reads any conversation, assigned or not', () => {
    expect(conversations.canAccessConversation(supervisor, { assigned_agent_id: null })).toBe(true)
    expect(conversations.canAccessConversation(supervisor, { assigned_agent_id: 'sop-9' })).toBe(true)
  })

  it('soporte reads their own conversation', () => {
    expect(conversations.canAccessConversation(soporte, { assigned_agent_id: 'sop-1' })).toBe(true)
  })

  it('soporte reads the unassigned queue so they can claim one', () => {
    expect(conversations.canAccessConversation(soporte, { assigned_agent_id: null })).toBe(true)
  })

  it("soporte cannot read somebody else's conversation", () => {
    expect(conversations.canAccessConversation(soporte, { assigned_agent_id: 'sop-9' })).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// listConversations — scoping
// ---------------------------------------------------------------------------

describe('listConversations', () => {
  it('scopes soporte to their own when include_unassigned is false', async () => {
    const q = setNextFrom({ data: [], error: null })
    await conversations.listConversations({ assigned_agent_id: 'sop-1' })
    const eq = q.ops.find((o) => o.op === 'eq')
    expect(eq?.args[0]).toBe('assigned_agent_id')
    expect(eq?.args[1]).toBe('sop-1')
  })

  it('includes the unassigned queue when include_unassigned is true', async () => {
    const q = setNextFrom({ data: [], error: null })
    await conversations.listConversations({
      assigned_agent_id: 'sop-1',
      include_unassigned: true,
    })
    // The queue is an OR. A null inside a uuid `in` list is a hard 500 in
    // Postgres (it is not an "IS NULL" test).
    const orOp = q.ops.find((o) => o.op === 'or')
    expect(orOp?.args[0]).toBe('assigned_agent_id.eq.sop-1,assigned_agent_id.is.null')
    expect(q.ops.some((o) => o.op === 'in')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// reassignConversation (W4)
// ---------------------------------------------------------------------------

describe('reassignConversation (W4)', () => {
  it('sends the reason and the expected version to the database', async () => {
    setNextRpc({
      data: [
        {
          conversation_id: 'cv-1',
          contact_id: 'ct-1',
          assigned_agent_id: 'u-1',
          status: 'open',
          last_message_at: null,
          last_message_preview: null,
          unread_count: 0,
          created_at: '2026-01-01',
          assignment_version: 2,
          previous_assignee_id: 'u-0',
          changed_at: '2026-01-02',
        },
      ],
      error: null,
    })

    const result = await conversations.reassignConversation(
      'cv-1',
      'u-1',
      'sup-1',
      'el cliente pidió hablar con ventas',
      1,
    )

    const [fn, args] = mockAdmin.rpc.mock.calls[0]
    expect(fn).toBe('reassign_conversation')
    expect(args).toMatchObject({
      p_conversation_id: 'cv-1',
      p_actor_id: 'sup-1',
      p_new_assignee_id: 'u-1',
      p_reason: 'el cliente pidió hablar con ventas',
      p_expected_version: 1,
    })
    expect(result.assigned_agent_id).toBe('u-1')
    expect(result.assignment_version).toBe(2)
    // La fila completa viene de la función: nada de campos inventados.
    expect(result.id).toBe('cv-1')
    expect(result.contact_id).toBe('ct-1')
    expect(result.status).toBe('open')
    expect(result.unread_count).toBe(0)
    expect(result.created_at).toBe('2026-01-01')
  })

  it('maps a stale version to 409', async () => {
    setNextRpc({ data: null, error: { code: 'C0004', message: 'version_conflict' } })
    await expect(
      conversations.reassignConversation('cv-1', 'u-1', 'sup-1', 'motivo', 1),
    ).rejects.toMatchObject({ code: 'version_conflict', status: 409 })
  })

  it('maps an inactive assignee to 400', async () => {
    setNextRpc({ data: null, error: { code: 'C0005', message: 'invalid_assignee' } })
    await expect(
      conversations.reassignConversation('cv-1', 'ghost', 'sup-1', 'motivo', 1),
    ).rejects.toMatchObject({ code: 'invalid_assignee', status: 400 })
  })

  it('maps a missing reason to 400', async () => {
    setNextRpc({ data: null, error: { code: 'C0001', message: 'reason_required' } })
    await expect(
      conversations.reassignConversation('cv-1', 'u-1', 'sup-1', '   ', 1),
    ).rejects.toMatchObject({ code: 'reason_required', status: 400 })
  })

  it('returns the conversation to the queue when assigned_agent_id is null', async () => {
    setNextRpc({
      data: [
        {
          conversation_id: 'cv-1',
          contact_id: 'ct-1',
          assigned_agent_id: null,
          status: 'open',
          last_message_at: null,
          last_message_preview: null,
          unread_count: 0,
          created_at: '2026-01-01',
          assignment_version: 3,
          previous_assignee_id: 'u-1',
          changed_at: '2026-01-02',
        },
      ],
      error: null,
    })

    const result = await conversations.reassignConversation('cv-1', null, 'sup-1', 'vuelve a la cola', 2)
    expect(mockAdmin.rpc.mock.calls[0][1]).toMatchObject({ p_new_assignee_id: null })
    expect(result.assigned_agent_id).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// takeConversation (recommendation 7)
// ---------------------------------------------------------------------------

describe('takeConversation', () => {
  it('claims an unassigned conversation through the guarded function', async () => {
    setNextRpc({
      data: [
        {
          id: 'cv-1',
          contact_id: 'ct-1',
          assigned_agent_id: 'sop-1',
          status: 'open',
          last_message_at: null,
          last_message_preview: null,
          unread_count: 0,
          created_at: '2026-01-01',
          assignment_version: 2,
        },
      ],
      error: null,
    })

    const result = await conversations.takeConversation('cv-1', 'sop-1')
    const [fn, args] = mockAdmin.rpc.mock.calls[0]
    expect(fn).toBe('take_conversation')
    expect(args).toMatchObject({ p_conversation_id: 'cv-1', p_actor_id: 'sop-1' })
    expect(result.assigned_agent_id).toBe('sop-1')
    expect(result.assignment_version).toBe(2)
  })

  it('returns 409 when somebody else already claimed it', async () => {
    setNextRpc({ data: null, error: { code: 'C0010', message: 'already_taken' } })
    await expect(conversations.takeConversation('cv-1', 'sop-2')).rejects.toMatchObject({
      code: 'already_taken',
      status: 409,
    })
  })

  it('returns 404 when the conversation does not exist (not "already taken")', async () => {
    setNextRpc({ data: null, error: { code: 'C0003', message: 'conversation_not_found' } })
    await expect(conversations.takeConversation('cv-ghost', 'sop-2')).rejects.toMatchObject({
      code: 'conversation_not_found',
      status: 404,
    })
  })
})

// ---------------------------------------------------------------------------
// escalateConversation (W3)
// ---------------------------------------------------------------------------

describe('escalateConversation (W3)', () => {
  const support = { id: 'sop-1', role_key: 'soporte' }
  const supervisor = { id: 'sup-1', display_name: 'Ana', suspended_at: null, deleted_at: null, role_key: 'supervisor' }
  const openChat = { id: 'cv-1', status: 'open', assigned_agent_id: support.id }
  const linked = () => setNextFrom({ data: { supervisor_id: supervisor.id } })

  it('does not look for a fallback recipient without a team link', async () => {
    setNextFrom({ data: null })
    await expect(conversations.escalateConversation('cv-1', 'any', support))
      .rejects.toMatchObject({ code: 'supervisor_not_configured', status: 409 })
    expect(mockAdmin.from.mock.calls).toEqual([['support_supervisors']])
  })

  it.each([
    { role_key: 'admin' }, { role_key: 'soporte' }, { role_key: 'coordinacion' },
    { suspended_at: '2026-01-01' }, { deleted_at: '2026-01-01' },
  ])('rejects an inactive or non-supervisor team member: %j', async (change) => {
    linked()
    setNextFrom({ data: { ...supervisor, ...change } })
    await expect(conversations.escalateConversation('cv-1', null, support))
      .rejects.toMatchObject({ code: 'supervisor_not_configured', status: 409 })
    expect(mockAdmin.from.mock.calls).toEqual([['support_supervisors'], ['profiles']])
  })

  it('ignores a client-supplied destination and preserves ownership', async () => {
    const team = linked()
    const profile = setNextFrom({ data: supervisor })
    const update = setNextFrom({ data: openChat })
    const result = await conversations.escalateConversation('cv-1', 'different-user', support)
    expect(team.ops).toContainEqual({ op: 'eq', args: ['support_id', support.id] })
    expect(profile.ops).toContainEqual({ op: 'eq', args: ['id', supervisor.id] })
    expect(update.ops).toContainEqual({ op: 'eq', args: ['assigned_agent_id', support.id] })
    expect(update.ops).toContainEqual({ op: 'is', args: ['escalated_to_id', null] })
    expect(update.ops).toContainEqual({ op: 'neq', args: ['status', 'closed'] })
    expect(update.ops.find((op) => op.op === 'update')?.args[0]).toEqual({
      escalated_to_id: supervisor.id, escalated_by_id: support.id, escalated_at: expect.any(String),
    })
    expect(result).toEqual({ conversation: openChat, escalated_to: supervisor.id, supervisor_name: 'Ana' })
  })

  it.each([
    [openChat, 'support_request_pending'],
    [{ ...openChat, assigned_agent_id: 'new-holder' }, 'forbidden'],
    [{ ...openChat, status: 'closed' }, 'conversation_finalized'],
  ] as const)('does not overwrite when update preconditions fail', async (latest, code) => {
    linked()
    setNextFrom({ data: supervisor })
    setNextFrom({ data: null })
    setNextFrom({ data: latest })
    await expect(conversations.escalateConversation('cv-1', null, support)).rejects.toMatchObject({ code })
  })

  it('preserves a privileged role’s explicitly granted recipient workflow', async () => {
    setNextFrom({ data: supervisor })
    setNextFrom({ data: openChat })
    await expect(conversations.escalateConversation('cv-1', supervisor.id, { id: 'admin', role_key: 'admin' }))
      .resolves.toMatchObject({ escalated_to: supervisor.id })
    expect(mockAdmin.from.mock.calls).toEqual([['profiles'], ['conversations']])
  })
})
