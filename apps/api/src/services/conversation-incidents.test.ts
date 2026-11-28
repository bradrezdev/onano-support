import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockAdmin: any = {
  rpc: vi.fn(),
}

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => mockAdmin,
}))

const incidents = await import('./conversation-incidents')

beforeEach(() => {
  mockAdmin.rpc.mockReset()
})

const INPUT = {
  conversation_id: 'c-1',
  actor_id: 'u-1',
  ticket_id: '3f0a1c2e-1111-4222-8333-444455556666',
  category_id: '8f1b0c3a-1111-4222-8333-444455556666',
  name: 'Pedido sin guía de rastreo',
  description: 'La guía nunca llegó al cliente.',
}

const ROW = {
  id: INPUT.ticket_id,
  name: INPUT.name,
  status: 'open',
  assigned_to: null,
  description_plain: INPUT.description,
  updated_at: '2026-03-03',
}

describe('openConversationIncident', () => {
  it('sends the ticket, the document and the id chosen by the caller', async () => {
    mockAdmin.rpc.mockResolvedValue({ data: [ROW], error: null })

    const out = await incidents.openConversationIncident(INPUT)

    expect(mockAdmin.rpc).toHaveBeenCalledWith('create_conversation_incident', {
      p_conversation_id: 'c-1',
      p_actor_id: 'u-1',
      p_ticket_id: INPUT.ticket_id,
      p_category_id: INPUT.category_id,
      p_name: 'Pedido sin guía de rastreo',
      p_description: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: INPUT.description }] },
        ],
      },
      p_description_plain: INPUT.description,
      p_theme_id: null,
      p_flow_id: null,
    })
    expect(out.id).toBe(INPUT.ticket_id)
  })

  it('refuses an empty description without touching the database', async () => {
    await expect(
      incidents.openConversationIncident({ ...INPUT, description: '   ' }),
    ).rejects.toMatchObject({ code: 'empty_description', status: 400 })
    expect(mockAdmin.rpc).not.toHaveBeenCalled()
  })

  it('maps the SQLSTATE of the function to its declared status', async () => {
    mockAdmin.rpc.mockResolvedValue({
      data: null,
      error: { code: 'C0014', message: 'ticket_id_conflict' },
    })

    await expect(incidents.openConversationIncident(INPUT)).rejects.toMatchObject({
      code: 'ticket_id_conflict',
      status: 409,
    })
  })

  it('maps the raised text when the SQLSTATE does not arrive', async () => {
    mockAdmin.rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'empty_description' },
    })

    await expect(incidents.openConversationIncident(INPUT)).rejects.toMatchObject({
      code: 'empty_description',
      status: 400,
    })
  })

  it('maps a foreign key violation to a 400 of the client', async () => {
    mockAdmin.rpc.mockResolvedValue({
      data: null,
      error: { code: '23503', message: 'insert violates foreign key constraint' },
    })

    await expect(incidents.openConversationIncident(INPUT)).rejects.toMatchObject({
      code: 'invalid_fk',
      status: 400,
    })
  })

  it('returns a 500 db_error for anything else', async () => {
    mockAdmin.rpc.mockResolvedValue({
      data: null,
      error: { code: '08006', message: 'connection failure' },
    })

    await expect(incidents.openConversationIncident(INPUT)).rejects.toMatchObject({
      code: 'db_error',
      status: 500,
    })
  })

  it('returns a 500 when the function answers with no row', async () => {
    mockAdmin.rpc.mockResolvedValue({ data: [], error: null })

    await expect(incidents.openConversationIncident(INPUT)).rejects.toMatchObject({
      code: 'db_error',
      status: 500,
    })
  })
})
