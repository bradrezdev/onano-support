import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchPush } from './push-dispatch'
import { GET } from '@/app/api/push/dispatch/route'

const { sendPush, getPushConfig, rpc } = vi.hoisted(() => ({
  sendPush: vi.fn(), getPushConfig: vi.fn(), rpc: vi.fn(),
}))
vi.mock('@/lib/supabase/admin', () => ({ createSupabaseAdminClient: () => ({ rpc }) }))
vi.mock('@/lib/web-push', async (load) => ({
  ...await load<typeof import('@/lib/web-push')>(),
  sendPush,
  getPushConfig,
}))

const job = { message_id: 'm-1', conversation_id: 'c-1', lease: 'l-1' }
const recipients = ['ok', 'expired', 'retry'].map((id) => ({ id }))

beforeEach(() => {
  getPushConfig.mockReset().mockReturnValue({ enabled: true })
  sendPush.mockReset().mockImplementation((_config, recipient) => ({
    ok: 'sent', expired: 'expired', retry: 'retry',
  })[recipient.id as string])
  rpc.mockReset().mockImplementation((procedure) => ({
    data: procedure === 'crm_push_claim' ? [job] : procedure === 'crm_push_recipients' ? recipients : null,
    error: null,
  }))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('push dispatch', () => {
  it('does not lease pending jobs if VAPID is disabled', async () => {
    getPushConfig.mockReturnValue(null)
    expect(await dispatchPush()).toEqual({ enabled: false, claimed: 0 })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('records processed deliveries, removes expired subscriptions and retries only remaining work', async () => {
    expect(await dispatchPush()).toEqual({ enabled: true, claimed: 1 })
    expect(sendPush).toHaveBeenCalledTimes(3)
    expect(rpc).toHaveBeenCalledWith('crm_push_drop', { p_id: 'expired' })
    expect(rpc).toHaveBeenCalledWith('crm_push_complete', {
      p_message: job.message_id,
      p_lease: job.lease,
      p_delivered: expect.arrayContaining(['ok', 'expired']),
      p_retry: true,
    })
    const completed = rpc.mock.calls.find(([procedure]) => procedure === 'crm_push_complete')
    expect(completed?.[1]?.p_delivered).not.toContain('retry')
  })

  it('rechecks authorization in subsequent recipient groups', async () => {
    const initial = Array.from({ length: 6 }, (_, index) => ({ id: `sub-${index}` }))
    rpc.mockResolvedValueOnce({ data: [job], error: null })
      .mockResolvedValueOnce({ data: initial, error: null })
      .mockResolvedValueOnce({ data: [], error: null })
    sendPush.mockResolvedValue('sent')
    await dispatchPush()
    expect(sendPush).toHaveBeenCalledTimes(5)
    expect(rpc).toHaveBeenCalledWith('crm_push_complete', expect.objectContaining({ p_retry: true }))
  })
})

describe('GET /api/push/dispatch', () => {
  it('rejects anonymous and unknown cron requests; only valid secret can lease jobs', async () => {
    const url = 'https://api.example.test/api/push/dispatch'
    const key = 'a'.repeat(32)
    vi.stubEnv('CRON_SECRET', key)
    expect((await GET(new Request(url))).status).toBe(401)
    expect((await GET(new Request(url, { headers: { authorization: `Bearer ${'b'.repeat(32)}` } }))).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
    expect((await GET(new Request(url, { headers: { authorization: `Bearer ${key}` } }))).status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('crm_push_claim')
  })
})
