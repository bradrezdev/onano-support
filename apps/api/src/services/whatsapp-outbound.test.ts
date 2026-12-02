import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sendOutboundReply, WhatsappOutboundError } from './whatsapp-outbound'

// ---------------------------------------------------------------------------
// Mocks: el cliente de Supabase (admin) y el de Twilio.
// ---------------------------------------------------------------------------

type Response = { data: unknown; error?: unknown }

class QueryMock {
  /** El UPDATE puede fallar (se inyecta con `updateError`). */
  private updateFailed = false
  constructor(
    private readonly payload: Response,
    private readonly onUpdate?: (rows: unknown) => void,
  ) {}
  select() { return this }
  eq() { return this }
  is() { return this }
  order() { return this }
  limit() { return this }
  update(rows?: unknown) {
    this.onUpdate?.(rows)
    this.updateFailed = true
    return this
  }
  maybeSingle(): Promise<Response> {
    const d = Array.isArray(this.payload.data) ? this.payload.data[0] : this.payload.data
    return Promise.resolve({ ...this.payload, data: d ?? null })
  }
  single(): Promise<Response> {
    const d = Array.isArray(this.payload.data) ? this.payload.data[0] : this.payload.data
    return Promise.resolve({ ...this.payload, data: d })
  }
  then<T>(onFulfilled: (v: Response) => T): Promise<T> {
    const payload = this.updateFailed && updateError ? { data: null, error: updateError } : this.payload
    return Promise.resolve(payload).then(onFulfilled)
  }
}

/** El error del siguiente UPDATE, si hay que simular que la escritura falla. */
let updateError: unknown = null

const tables: Record<string, Response> = {}
const updates: { table: string; rows: unknown }[] = []
const rpcCalls: { fn: string; args: unknown }[] = []

const mockAdmin: any = {
  from: vi.fn((table: string) => new QueryMock(tables[table] ?? { data: null }, (rows) => updates.push({ table, rows }))),
  rpc: vi.fn((fn: string, args: unknown) => {
    rpcCalls.push({ fn, args })
    return Promise.resolve({ data: [{ id: 'msg-1', conversation_id: 'conv-1', direction: 'out', body: 'hola', twilio_sid: null, twilio_status: 'queued', sent_by_id: 'agent-1', created_at: '2026-12-02T00:00:00Z' }], error: null })
  }),
}

vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => mockAdmin }))

const mockCreate = vi.fn()
const mockNotConfigured = vi.hoisted(() =>
  class TwilioNotConfiguredError extends Error {
    missing: string[]
    constructor(missing: string[]) {
      super(`Twilio no está configurado (falta: ${missing.join(', ')})`)
      this.missing = missing
    }
  },
)
const mockSettings = vi.hoisted(() =>
  vi.fn(() => ({
    accountSid: 'AC123',
    apiKey: 'SK123',
    apiSecret: 'secret',
    authToken: 'token',
    from: 'whatsapp:+12058946147',
  })),
)

vi.mock('@/lib/twilio', () => ({
  twilioSettings: mockSettings,
  twilioClient: () => ({ messages: { create: mockCreate } }),
  statusCallbackUrl: () => undefined,
  whatsappAddress: (phone: string) => `whatsapp:${phone.replace(/^whatsapp:/, '')}`,
  twilioErrorCode: (error: unknown) => {
    const code = (error as { code?: unknown }).code
    return typeof code === 'number' ? code : null
  },
  TwilioNotConfiguredError: mockNotConfigured,
}))

const HOY = new Date('2026-12-02T12:00:00Z')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(HOY)
  for (const key of Object.keys(tables)) delete tables[key]
  updates.length = 0
  rpcCalls.length = 0
  updateError = null
  mockSettings.mockReturnValue({
    accountSid: 'AC123',
    apiKey: 'SK123',
    apiSecret: 'secret',
    authToken: 'token',
    from: 'whatsapp:+12058946147',
  })
  mockCreate.mockResolvedValue({ sid: 'SM123', status: 'queued' })
})

describe('envío saliente a WhatsApp', () => {
  it('registra el mensaje, lo envía y guarda el MessageSid', async () => {
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }

    const result = await sendOutboundReply({
      conversation_id: 'conv-1',
      body: 'Ya lo resolvimos.',
      sent_by_id: 'agent-1',
      actor_role: 'soporte',
    })

    expect(result.twilio_sid).toBe('SM123')
    expect(result.twilio_status).toBe('queued')
    // El registro va ANTES del envío: primero se valida la asignación.
    expect(rpcCalls[0]?.fn).toBe('append_outbound_message')
    expect(mockCreate).toHaveBeenCalledTimes(1)
    const sent = mockCreate.mock.calls[0][0]
    expect(sent.from).toBe('whatsapp:+12058946147')
    expect(sent.to).toBe('whatsapp:+525551234567')
    expect(sent.body).toBe('Ya lo resolvimos.')
    // Y el MessageSid queda en la fila.
    const marked = updates.find((u) => u.table === 'messages' && (u.rows as { twilio_sid?: string }).twilio_sid)
    expect(marked?.rows).toMatchObject({ twilio_sid: 'SM123', twilio_status: 'queued' })
  })

  it('fuera de la ventana de 24 h no escribe ni envía', async () => {
    tables['messages'] = { data: [{ created_at: '2026-11-30T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'window_closed', status: 409 })
    expect(mockCreate).not.toHaveBeenCalled()
    expect(rpcCalls).toHaveLength(0)
  })

  it('un cliente que nunca escribió tampoco admite respuesta libre', async () => {
    tables['messages'] = { data: null }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'window_closed', status: 409 })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('sin credenciales de Twilio responde 503 y no registra nada', async () => {
    mockSettings.mockImplementation(() => {
      throw new mockNotConfigured(['TWILIO_AUTH_TOKEN'])
    })
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'twilio_not_configured', status: 503 })
    expect(rpcCalls).toHaveLength(0)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('un cliente sin teléfono no se puede responder', async () => {
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: null } }] }

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'contact_without_phone', status: 422 })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('si Twilio rechaza el envío, la fila queda marcada como fallida', async () => {
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }
    mockCreate.mockRejectedValue(Object.assign(new Error('Twilio is down'), { code: 20001 }))

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'send_failed', status: 502 })
    const failed = updates.find((u) => (u.rows as { twilio_status?: string }).twilio_status === 'failed')
    expect(failed).toBeTruthy()
  })

  it('el error 63016 de Twilio se traduce a ventana cerrada', async () => {
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }
    mockCreate.mockRejectedValue(Object.assign(new Error('Outside messaging window'), { code: 63016 }))

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'window_closed', status: 409 })
  })

  it('si el mensaje salió pero no se puede registrar el MessageSid, NO se marca como fallido', async () => {
    // El mensaje ESTÁ en WhatsApp: marcarlo `failed` sería mentir, y el
    // agente lo mandaría otra vez (el cliente recibiría el doble).
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }
    updateError = { message: 'duplicate key value violates unique constraint "messages_twilio_sid_key"' }

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toMatchObject({ code: 'send_unrecorded', status: 500 })
    expect(mockCreate).toHaveBeenCalledTimes(1)
    expect(updates.find((u) => (u.rows as { twilio_status?: string }).twilio_status === 'failed')).toBeFalsy()
  })

  it('un actor que no es el titular recibe assignment_changed ANTES de mirar nada más', async () => {
    // El chat es de otro: el error tiene que ser de autorización, no un 503
    // por la configuración de Twilio ni un 409 por la ventana.
    tables['conversations'] = {
      data: [{ assigned_agent_id: 'otro-agente', contact: { whatsapp_number: '+525551234567' } }],
    }
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }

    await expect(
      sendOutboundReply({
        conversation_id: 'conv-1',
        body: 'hola',
        sent_by_id: 'agent-1',
        actor_role: 'soporte',
      }),
    ).rejects.toMatchObject({ code: 'assignment_changed', status: 409 })
    expect(rpcCalls).toHaveLength(0)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('si el agente perdió el chat, no se envía nada', async () => {
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }
    mockAdmin.rpc.mockRejectedValueOnce(Object.assign(new Error('assignment_changed'), { code: 'C0007' }))

    await expect(
      sendOutboundReply({ conversation_id: 'conv-1', body: 'hola', sent_by_id: 'agent-1', actor_role: 'soporte' }),
    ).rejects.toThrow()
    expect(mockCreate).not.toHaveBeenCalled()
  })
})
