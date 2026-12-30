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
  storage: { from: () => ({
    upload: async () => ({ error: null }),
    createSignedUrl: async () => ({ data: { signedUrl: 'https://example.invalid/guia.pdf' } }),
  }) },
  from: vi.fn((table: string) => new QueryMock(tables[table] ?? { data: null }, (rows) => updates.push({ table, rows }))),
  rpc: vi.fn((fn: string, args: unknown) => {
    rpcCalls.push({ fn, args })
    return Promise.resolve({ data: [{ id: 'msg-1', conversation_id: 'conv-1', direction: 'out', body: 'hola', twilio_sid: null, twilio_status: 'queued', sent_by_id: 'agent-1', created_at: '2026-12-02T00:00:00Z' }], error: null })
  }),
}

vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => mockAdmin }))

const mockCreate = vi.fn()
const mockContent = vi.fn()
const mockApproval = vi.fn()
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
  twilioClient: () => ({ messages: { create: mockCreate }, content: { v1: { contents: () => ({
    fetch: mockContent,
    approvalFetch: { get: () => ({ fetch: mockApproval }) },
  }) } } }),
  statusCallbackUrl: () => undefined,
  whatsappAddress: (phone: string) => `whatsapp:${phone.replace(/^whatsapp:/, '')}`,
  twilioErrorCode: (error: unknown) => {
    const code = (error as { code?: unknown }).code
    return typeof code === 'number' ? code : null
  },
  twilioErrorDetails: (error: unknown) => {
    const e = (error ?? {}) as { code?: unknown; status?: unknown; message?: unknown; moreInfo?: unknown }
    return {
      code: typeof e.code === 'number' ? e.code : null,
      status: typeof e.status === 'number' ? e.status : null,
      message: typeof e.message === 'string' ? e.message : null,
      more_info: typeof e.moreInfo === 'string' ? e.moreInfo : null,
    }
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

  it('envía un PDF usando MediaUrl, sin Body', async () => {
    tables.messages = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables.conversations = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }
    const file = new File(['%PDF-1.7'], 'guia.pdf', { type: 'application/pdf' })
    const input = { conversation_id: 'conv-1', sent_by_id: 'agent-1', actor_role: 'soporte', file } as const
    await expect(sendOutboundReply({ ...input, body: 'Texto' })).rejects.toMatchObject({ code: 'pdf_caption_unsupported' })
    expect(rpcCalls).toHaveLength(0)
    expect(mockCreate).not.toHaveBeenCalled()
    await sendOutboundReply({ ...input, body: '' })
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ mediaUrl: ['https://example.invalid/guia.pdf'] }))
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('body')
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

// ---------------------------------------------------------------------------
// El fallo de Twilio se DISTINGUE. Antes, cualquier error de Twilio salía
// como el mismo texto ("revisa el estado del remitente y los límites de la
// cuenta"), y ese texto mandaba al operador a investigar la causa
// equivocada: una API Key que no autentica no es un remitente dado de baja.
// ---------------------------------------------------------------------------

describe('el fallo de Twilio se nombra', () => {
  const listo = () => {
    tables['messages'] = { data: [{ created_at: '2026-12-02T11:00:00Z' }] }
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', contact: { whatsapp_number: '+525551234567' } }] }
  }
  const enviar = () =>
    sendOutboundReply({
      conversation_id: 'conv-1',
      body: 'hola',
      sent_by_id: 'agent-1',
      actor_role: 'soporte',
    })

  it('una credencial que no autentica no se reporta como remitente ni como límite', async () => {
    listo()
    // 8001 es lo que devuelve Twilio cuando el par API Key/Secret no vale.
    mockCreate.mockRejectedValue(
      Object.assign(new Error("actor doesn't have any assertions"), { code: 8001, status: 401 }),
    )

    await expect(enviar()).rejects.toMatchObject({ code: 'twilio_unauthorized', status: 503 })
  })

  it('un remitente que no está registrado en WhatsApp tiene su propio código', async () => {
    listo()
    mockCreate.mockRejectedValue(
      Object.assign(new Error("The 'From' number is not a valid WhatsApp sender"), { code: 21211, status: 400 }),
    )

    await expect(enviar()).rejects.toMatchObject({ code: 'sender_not_registered', status: 502 })
  })

  it('un remitente que no puede escribir a ese destinatario tiene su propio código', async () => {
    listo()
    mockCreate.mockRejectedValue(
      Object.assign(new Error('Permission to send WhatsApp messages to this recipient is not granted'), {
        code: 21408,
        status: 403,
      }),
    )

    await expect(enviar()).rejects.toMatchObject({ code: 'sender_not_allowed', status: 502 })
  })

  it('un límite de la cuenta tiene su propio código', async () => {
    listo()
    mockCreate.mockRejectedValue(
      Object.assign(new Error("Account's daily messages limit reached"), { code: 22371, status: 429 }),
    )

    await expect(enviar()).rejects.toMatchObject({ code: 'account_limit', status: 502 })
  })

  it('un fallo que no se sabe clasificar sigue siendo send_failed', async () => {
    listo()
    mockCreate.mockRejectedValue(Object.assign(new Error('Twilio is down'), { code: 20001, status: 503 }))

    await expect(enviar()).rejects.toMatchObject({ code: 'send_failed', status: 502 })
  })

  it('el error real de Twilio queda en el log del servidor', async () => {
    listo()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockCreate.mockRejectedValue(
      Object.assign(new Error("actor doesn't have any assertions"), { code: 8001, status: 401 }),
    )

    await expect(enviar()).rejects.toThrow()
    // Sin esto, nadie puede saber qué dijo Twilio: el error se tragaba entero.
    const registrado = log.mock.calls.flat().join(' ')
    expect(registrado).toContain('8001')
    expect(registrado).toContain("actor doesn't have any assertions")

    log.mockRestore()
  })
})

describe('plantilla de inicio fuera de ventana', () => {
  const sid = 'HX' + '1'.repeat(32)
  const body = 'Hola, somos ONANO. ¿Podemos ayudarte?'
  const input = { conversation_id: 'conv-1', sent_by_id: 'agent-1', actor_role: 'soporte', body: '',
    start_template: { confirmed_body: body, opt_in: true as const } }
  beforeEach(() => {
    vi.stubEnv('TWILIO_START_TEMPLATE_SID', sid)
    tables['conversations'] = { data: [{ assigned_agent_id: 'agent-1', status: 'open', contact: { whatsapp_number: '+525551234567' } }] }
    mockContent.mockResolvedValue({ types: { 'twilio/text': { body } }, variables: {} })
    mockApproval.mockResolvedValue({ whatsapp: { status: 'approved' } })
  })
  it('solo usa ContentSid aprobado y registra el texto exacto', async () => {
    try {
      await sendOutboundReply(input)
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ contentSid: sid, to: 'whatsapp:+525551234567' }))
      expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('body')
      expect(rpcCalls[0].args).toMatchObject({ p_body: body })
    } finally { vi.unstubAllEnvs() }
  })
  it('rechaza plantilla no aprobada antes de escribir', async () => {
    try {
      mockApproval.mockResolvedValue({ whatsapp: { status: 'pending' } })
      await expect(sendOutboundReply(input)).rejects.toMatchObject({ code: 'template_unavailable' })
      expect(rpcCalls).toHaveLength(0)
      expect(mockCreate).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })
  it('rechaza falta de consentimiento antes de consultar el proveedor', async () => {
    try {
      await expect(sendOutboundReply({ ...input, start_template: { ...input.start_template, opt_in: false as unknown as true } })).rejects.toMatchObject({ code: 'template_unavailable' })
      expect(mockContent).not.toHaveBeenCalled()
      expect(mockApproval).not.toHaveBeenCalled()
      expect(mockCreate).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })
  it('rechaza una vista previa antigua', async () => {
    try {
      await expect(sendOutboundReply({ ...input, start_template: { ...input.start_template, confirmed_body: 'Otro texto' } })).rejects.toMatchObject({ code: 'template_unavailable' })
      expect(mockCreate).not.toHaveBeenCalled()
    } finally { vi.unstubAllEnvs() }
  })
})
