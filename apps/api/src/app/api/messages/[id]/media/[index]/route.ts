import { requirePermission } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { canReadConversationHistory } from '@/services/conversation-history'
import type { Conversation } from '@/services/conversations'
import { readChatFile } from '@/services/chat-media'

// Only render media that the browser can preview safely. Document bytes use
// attachment disposition even if someone opens the API URL directly.
const mediaExtensions = new Map<string, string>(Object.entries({
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac',
  'audio/amr': 'amr', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/3gpp': '3gp',
}))

const documentExtensions = new Map<string, string>(Object.entries({
  'application/pdf': 'pdf', 'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/vcard': 'vcf', 'text/x-vcard': 'vcf', 'application/octet-stream': 'bin',
}))

export async function GET(request: Request, ctx: {params: Promise<{id:string; index:string}>}) {
  const auth = await requirePermission(['conversation.read'],request)
  if ('error' in auth) return auth.error
  const {id,index} = await ctx.params
  if (!/^\d{1,2}$/.test(index)) return new Response(null,{status:404})
  const {data,error} = await createSupabaseAdminClient().from('messages')
    .select('media_urls, conversation:conversations!inner(contact_id,status,assigned_agent_id)')
    .eq('id',id).maybeSingle<{media_urls:unknown; conversation:Pick<Conversation,'contact_id'|'status'|'assigned_agent_id'>}>()
  if (error) return new Response(null,{status:500})
  try {
    if (!data || !(await canReadConversationHistory(auth.user, data.conversation))) return new Response(null,{status:404})
  } catch { return new Response(null,{status:500}) }
  const ref = Array.isArray(data.media_urls) && data.media_urls[Number(index)]
  if (typeof ref !== 'string') return new Response(null,{status:404})
  const file = await readChatFile(ref)
  if (!file) return new Response(null,{status:404})
  const type = file.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? ''
  const previewExtension = mediaExtensions.get(type)
  const extension = previewExtension ?? documentExtensions.get(type)
  if (!extension) return new Response(null,{status:415})

  const download = !previewExtension || new URL(request.url).searchParams.get('download') === '1'
  return new Response(file.body, {headers: {
    'Content-Type': type,
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="adjunto-${Number(index) + 1}.${extension}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  }})
}
