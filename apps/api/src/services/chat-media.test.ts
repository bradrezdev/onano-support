import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readChatFile, storeChatFile } from './chat-media'

const storage = vi.hoisted(() => ({
  upload: vi.fn(), createSignedUrl: vi.fn(), remove: vi.fn(),
}))
vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => ({ storage: { from: () => storage } }),
}))

describe('archivos privados del chat', () => {
  beforeEach(() => { vi.resetAllMocks() })

  it('rechaza un archivo de texto presentado como imagen antes de subirlo', async () => {
    const file = new File(['not an image'], 'foto.jpg', { type: 'image/jpeg' })
    await expect(storeChatFile('chat', file)).rejects.toThrow('formato')
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('guarda el archivo por conversación y firma solo la entrega al proveedor', async () => {
    storage.upload.mockResolvedValue({error:null})
    storage.createSignedUrl.mockResolvedValue({data:{signedUrl:'https://example.invalid/signed'},error:null})
    const bytes = Uint8Array.from([255,216,255,224])
    const file = new File([bytes], 'foto.jpg', {type:'image/jpeg'})
    const result = await storeChatFile('chat', file)
    expect(result.path).toMatch(/^attachments\/chat\/.+\.jpg$/)
    expect(storage.createSignedUrl).toHaveBeenCalledWith(result.path,3600)
  })

  it.each(['application/pdf', 'application/octet-stream', ''])('sube PDF validado con MIME correcto (%s)', async (type) => {
    storage.upload.mockResolvedValue({ error: null })
    storage.createSignedUrl.mockResolvedValue({ data: { signedUrl: 'https://example.invalid/pdf' } })
    const pdf = new File(['%PDF-1.7\n%%EOF'], 'guia.PDF', { type })
    const result = await storeChatFile('chat', pdf)
    expect(result.path).toMatch(/\.pdf$/)
    expect(storage.upload).toHaveBeenCalledWith(result.path, expect.any(Buffer), { contentType: 'application/pdf' })
  })

  it('rechaza un archivo falso con nombre y tipo de PDF', async () => {
    const file = new File(['<html>'], 'falso.pdf', { type: 'application/pdf' })
    await expect(storeChatFile('chat', file)).rejects.toThrow('formato')
    expect(storage.upload).not.toHaveBeenCalled()
  })

  it('descarta las referencias externas que no pertenecen a Twilio', async () => {
    await expect(readChatFile('https://example.invalid/foto')).resolves.toBeNull()
  })
})
