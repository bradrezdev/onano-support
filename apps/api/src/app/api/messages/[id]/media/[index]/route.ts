import { requirePermission } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { canReadConversationHistory } from '@/services/conversation-history'
import type { Conversation } from '@/services/conversations'
import { readChatFile } from '@/services/chat-media'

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
  if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp)|audio\/(mpeg|mp4|aac|amr|ogg|opus|3gpp))$/.test(type)) return new Response(null,{status:415})
  return new Response(file.body,{headers:{'Content-Type':type,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}})
}
