import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { dispatchPush } from '@/services/push-dispatch'

export const maxDuration = 30

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  const provided = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = Buffer.from(`Bearer ${secret ?? ''}`)
  if (!secret || secret.length < 32 || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return NextResponse.json({ code: 'unauthorized' }, { status: 401 })
  }
  try {
    return NextResponse.json({ data: await dispatchPush() }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ code: 'push_dispatch_failed' }, { status: 503 })
  }
}
