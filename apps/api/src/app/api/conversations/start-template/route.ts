import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { configuredStartTemplate } from '@/services/whatsapp-outbound'

export async function GET(request: Request) {
  const auth = await requirePermission(['conversation.assign'], request)
  if ('error' in auth) return auth.error
  try {
    const template = await configuredStartTemplate()
    return NextResponse.json({ data: template ? { body: template.body } : null })
  } catch {
    return NextResponse.json({ message: 'No se pudo verificar la plantilla en Twilio.' }, { status: 503 })
  }
}
