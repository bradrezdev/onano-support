import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getPushConfig, messageNotification, sendPush, type PushRecipient } from '@/lib/web-push'

type Job = { message_id: string; conversation_id: string; lease: string }
export async function dispatchPush() {
  const config = getPushConfig()
  if (!config) return { enabled: false, claimed: 0 }
  const db = createSupabaseAdminClient()
  const result = await db.rpc('crm_push_claim')
  if (result.error) throw new Error('push_claim_failed')
  const jobs = (result.data ?? []) as Job[]

  const outcomes = await Promise.allSettled(jobs.map(async (job) => {
    const selected = await db.rpc('crm_push_recipients', { p_message: job.message_id, p_lease: job.lease })
    if (selected.error) throw new Error('push_recipients_failed')
    const recipients = (selected.data ?? []) as PushRecipient[]
    const batch = recipients.slice(0, 20)
    // At most 20 concurrent requests across four leased events. Recheck the
    // active owner and effective access between groups, not just on enqueue.
    const handled: string[] = []
    let retry = recipients.length > batch.length
    for (let offset = 0; offset < batch.length; offset += 5) {
      const group = batch.slice(offset, offset + 5)
      const latest = offset === 0 ? selected : await db.rpc('crm_push_recipients', {
        p_message: job.message_id, p_lease: job.lease,
      })
      if (latest.error) throw new Error('push_recheck_failed')
      const active = new Set(((latest.data ?? []) as PushRecipient[]).map(({ id }) => id))
      await Promise.all(group.map(async (recipient) => {
        if (!active.has(recipient.id)) {
          retry = true
          return
        }
        const outcome = await sendPush(config, recipient, messageNotification(job.conversation_id))
        if (outcome === 'retry') {
          retry = true
          return
        }
        handled.push(recipient.id)
        if (outcome === 'expired') {
          const dropped = await db.rpc('crm_push_drop', { p_id: recipient.id })
          if (dropped.error) console.warn('[web push] no se pudo limpiar una suscripción vencida')
        }
        if (outcome === 'rejected') console.warn('[web push] el servicio rechazó una entrega')
      }))
    }
    const completed = await db.rpc('crm_push_complete', {
      p_message: job.message_id,
      p_lease: job.lease,
      p_delivered: handled,
      p_retry: retry,
    })
    if (completed.error) throw new Error('push_complete_failed')
  }))
  if (outcomes.some((outcome) => outcome.status === 'rejected')) throw new Error('push_jobs_failed')
  return { enabled: true, claimed: jobs.length }
}

export async function dispatchPushAfterResponse() {
  try {
    await dispatchPush()
  } catch {
    // Keep a failed lease for the scheduler to retry after expiration.
    console.error('[web push] no se pudo procesar la cola de entrega')
  }
}
