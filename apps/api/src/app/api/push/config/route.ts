import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { getPushConfig } from '@/lib/web-push'

export async function GET(request: Request) {
  const result = await requirePermission(['conversation.read'], request)
  if ('error' in result) return result.error
  return NextResponse.json({ data: { publicKey: getPushConfig()?.publicKey ?? null } }, {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
