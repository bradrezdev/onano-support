import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

const mocked = vi.hoisted(() => ({
  permission: vi.fn(), canRead: vi.fn(), message: vi.fn(), read: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ requirePermission: mocked.permission }))
vi.mock('@/services/conversation-history', () => ({ canReadConversationHistory: mocked.canRead }))
vi.mock('@/services/chat-media', () => ({ readChatFile: mocked.read }))
vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocked.message }) }) }) }),
}))

const req = (query = '') => GET(new Request(`https://example.test/api/messages/1/media/0${query}`), {
  params: Promise.resolve({ id: '1', index: '0' }),
})

describe('medios privados del historial', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocked.permission.mockResolvedValue({ user: { id: 'agent' } })
    mocked.canRead.mockResolvedValue(true)
    mocked.message.mockResolvedValue({ data: { media_urls: ['private-ref'], conversation: { status: 'closed' } } })
  })

  it('entrega un PDF como descarga privada con extensión correcta', async () => {
    mocked.read.mockResolvedValue(new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } }))
    const response = await req()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="adjunto-1.pdf"')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.text()).toBe('%PDF-1.7')
  })

  it.each([['', 'inline'], ['?download=1', 'attachment']])('permite ver y descargar video (%s)', async (query, disposition) => {
    mocked.read.mockResolvedValue(new Response('video', { headers: { 'Content-Type': 'video/mp4' } }))
    expect((await req(query)).headers.get('content-disposition')).toBe(`${disposition}; filename="adjunto-1.mp4"`)
  })

  it('no busca bytes si no hay permiso para leer el historial', async () => {
    mocked.canRead.mockResolvedValue(false)
    expect((await req('?download=1')).status).toBe(404)
    expect(mocked.read).not.toHaveBeenCalled()
  })

  it('no sirve HTML como adjunto del chat', async () => {
    mocked.read.mockResolvedValue(new Response('<h1>HTML</h1>', { headers: { 'Content-Type': 'text/html' } }))
    expect((await req()).status).toBe(415)
  })
})
