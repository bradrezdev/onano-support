import { describe, it, expect, beforeEach, vi } from 'vitest'
const f = vi.hoisted(() => ({ auth: vi.fn(), read: vi.fn(), write: vi.fn(), send: vi.fn(), row: vi.fn(), file: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireAllPermissions: f.auth }))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: f.row }) }) }) }) }))
vi.mock('@/services/conversation-history', () => ({ canReadConversationHistory: f.read }))
vi.mock('@/services/conversations', async (original) => ({ ...(await original<typeof import('@/services/conversations')>()), assertCanWriteToConversation: f.write }))
vi.mock('@/services/whatsapp-outbound', async (original) => ({ ...(await original<typeof import('@/services/whatsapp-outbound')>()), sendOutboundReply: f.send }))
vi.mock('@/services/chat-media', async (original) => ({ ...(await original<typeof import('@/services/chat-media')>()), readChatFile: f.file }))
import { POST } from './route'
import { ConversationError } from '@/services/conversations'
const destination = '10000000-0000-4000-8000-000000000001'
const source = '10000000-0000-4000-8000-000000000002'
const req = (body: unknown) => POST(new Request('https://crm.example/api/messages/m1/forward', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: 'm1' }) })
beforeEach(() => {
  vi.resetAllMocks()
  f.auth.mockResolvedValue({ user: { id: 'agent', role: 'soporte' } })
  f.read.mockResolvedValue(true)
  f.write.mockResolvedValue(undefined)
  f.row.mockResolvedValue({ data: { body: 'Hola', media_urls: ['attachments/test.pdf'], conversation_id: source, conversation: { contact_id: 'c', assigned_agent_id: 'agent', status: 'open' } }, error: null })
  f.send.mockResolvedValue({ message: { id: 'new' } })
})
describe('reenviar mensaje', () => {
  it('revalida el origen y destino, y envía el texto guardado, no contenido del cliente HTTP', async () => {
    expect((await req({ destination_id: destination })).status).toBe(201)
    expect(f.write).toHaveBeenCalledWith({ conversation_id: destination, actor_id: 'agent', actor_role: 'soporte' })
    expect(f.send).toHaveBeenCalledWith({ conversation_id: destination, body: 'Hola', sent_by_id: 'agent', actor_role: 'soporte' })
    expect((await req({ destination_id: destination, body: 'forjado' })).status).toBe(400)
  })
  it('sin acceso al origen o al destino no reenvía ni descarga', async () => {
    f.read.mockResolvedValueOnce(false)
    expect((await req({ destination_id: destination, media_index: 0 })).status).toBe(404)
    f.write.mockRejectedValueOnce(new ConversationError('assignment_changed', 'No asignado', 409))
    expect((await req({ destination_id: destination, media_index: 0 })).status).toBe(409)
    expect(f.file).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
  })
  it('reenvía un archivo como copia validada y no como URL ajena ni texto', async () => {
    f.file.mockResolvedValue(new Response('%PDF-test', { headers: { 'content-type': 'application/pdf' } }))
    expect((await req({ destination_id: destination, media_index: 0 })).status).toBe(201)
    const input = f.send.mock.calls[0][0]
    expect(input.body).toBe('')
    expect(input.file).toBeInstanceOf(File)
    expect(input.file.type).toBe('application/pdf')
    expect(await input.file.text()).toBe('%PDF-test')
  })
  it('rechaza el mismo chat y archivos sobre el límite', async () => {
    expect((await req({ destination_id: source })).status).toBe(400)
    f.file.mockResolvedValue(new Response(new Uint8Array(4000001), { headers: { 'content-type': 'application/pdf' } }))
    expect((await req({ destination_id: destination, media_index: 0 })).status).toBe(400)
    expect(f.send).not.toHaveBeenCalled()
  })
})
