import { NextResponse } from 'next/server'
import { requirePermission } from '@/lib/auth'
import { getStaffOverview } from '@/services/admin-overview'

export async function GET(request: Request) {
  const auth = await requirePermission(['admin.viewAccounts'], request)
  if ('error' in auth) return auth.error

  try {
    return NextResponse.json({ data: await getStaffOverview() })
  } catch {
    return NextResponse.json({ code: 'db_error', message: 'No se pudo consultar el equipo.' }, { status: 500 })
  }
}
