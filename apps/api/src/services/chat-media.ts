import { randomUUID } from 'node:crypto'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export class MediaValidationError extends Error {}

export function isChatPdf(file: Pick<File, 'type' | 'name'>) {
  return file.type === 'application/pdf' ||
    ((!file.type || file.type === 'application/octet-stream') && /\.pdf$/i.test(file.name))
}
const extensions: Record<string,string> = {
  'image/jpeg':'jpg', 'image/png':'png', 'audio/mpeg':'mp3', 'audio/mp4':'m4a',
  'audio/aac':'aac','audio/amr':'amr','audio/ogg':'ogg','video/mp4':'mp4', 'application/pdf':'pdf',
}

function matches(type: string, bytes: Buffer) {
  const head = bytes.toString('ascii', 0, 12)
  if (type === 'application/pdf') return bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
  if (type === 'image/jpeg') return bytes.subarray(0,3).toString('hex') === 'ffd8ff'
  if (type === 'image/png') return bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a'
  if (type === 'audio/mp4' || type === 'video/mp4') return head.slice(4,8) === 'ftyp'
  if (type === 'audio/amr') return head.startsWith('#!AMR')
  if (type === 'audio/ogg') return head.startsWith('OggS')
  return head.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)
}

export async function storeChatFile(chat: string, file: File) {
  const contentType = isChatPdf(file) ? 'application/pdf' : file.type
  const ext = extensions[contentType]
  if (!ext || !file.size || file.size > 4000000) throw new MediaValidationError('Formato no admitido o archivo superior a 4 MB.')
  const bytes = Buffer.from(await file.arrayBuffer())
  if (!matches(contentType, bytes)) throw new MediaValidationError('El contenido no corresponde al formato del archivo.')
  const storage = createSupabaseAdminClient().storage.from('whatsapp-media')
  const path = `attachments/${chat}/${randomUUID()}.${ext}`
  const upload = await storage.upload(path, bytes, { contentType })
  if (upload.error) throw upload.error
  const signed = await storage.createSignedUrl(path, 3600)
  if (signed.error || !signed.data) {
    await storage.remove([path])
    throw new Error('No se pudo preparar el archivo para WhatsApp')
  }
  return {path, url:signed.data.signedUrl}
}

// Only fetch native Twilio media belonging to our account. Credentials are
// confined to the first hop. Twilio may redirect to its signed CDN URL.
export async function readChatFile(reference: string) {
  if (reference.startsWith('attachments/')) {
    const {data,error} = await createSupabaseAdminClient().storage.from('whatsapp-media').download(reference)
    if (error || !data) return null
    return new Response(data, {headers:{'Content-Type':data.type}})
  }
  const sid = process.env.TWILIO_ACCOUNT_SID
  const token = process.env.TWILIO_AUTH_TOKEN
  if (!sid || !token) return null
  let url: URL
  try { url = new URL(reference) } catch { return null }
  if (url.origin !== 'https://api.twilio.com' || url.username || url.password ||
      !url.pathname.startsWith('/2010-04-01/Accounts/'+sid+'/Messages/') ||
      !/\/Messages\/(?:MM|SM)[0-9a-f]{32}\/Media\/ME[0-9a-f]{32}$/i.test(url.pathname)) return null
  let response = await fetch(url, {headers:{Authorization:'Basic '+Buffer.from(sid+':'+token).toString('base64')},redirect:'manual', cache:'no-store'})
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location')
    if (!location || !location.startsWith('https://')) return null
    response = await fetch(location, {redirect:'error',cache:'no-store'})
  }
  return response.ok ? response : null
}
