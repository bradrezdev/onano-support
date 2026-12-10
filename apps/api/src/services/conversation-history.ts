import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { canAccessConversation, canWriteConversation, isPrivileged, type Conversation } from './conversations'

type Viewer = { id: string; role_key?: string | null; role?: string | null }
type ThreadScope = Pick<Conversation, 'contact_id' | 'assigned_agent_id' | 'status'>

export async function hasActiveContactAssignment(viewer: Viewer, contactId: string): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient().from('conversations')
    .select('id').eq('contact_id', contactId).eq('channel', 'whatsapp')
    .eq('assigned_agent_id', viewer.id).neq('status', 'closed').limit(1).maybeSingle()
  if (error) throw error
  return Boolean(data)
}

/** Message access only. Do not use this for internal notes or actions on a live chat. */
export async function canReadConversationHistory(viewer: Viewer, thread: ThreadScope): Promise<boolean> {
  if (thread.status !== 'closed') return canAccessConversation(viewer, thread)
  return canWriteConversation(viewer, thread) || await hasActiveContactAssignment(viewer, thread.contact_id)
}

export async function listClosedHistory(viewer: Viewer, contactId: string, viewingOwnActive: boolean) {
  const allForContact = isPrivileged(viewer) || viewingOwnActive || await hasActiveContactAssignment(viewer, contactId)
  let query = createSupabaseAdminClient().from('conversations')
    .select('id, finalized_at, last_message_at, last_message_preview, assigned_agent:profiles!conversations_assigned_agent_id_fkey(id, display_name)')
    .eq('contact_id', contactId).eq('status', 'closed')
    .order('finalized_at', { ascending: false, nullsFirst: false })
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .order('id').limit(50)
  if (!allForContact) query = query.eq('assigned_agent_id', viewer.id)
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}
