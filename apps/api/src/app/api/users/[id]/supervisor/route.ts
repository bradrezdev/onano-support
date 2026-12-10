import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission } from '@/lib/auth'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { parseJson } from '@/lib/validate'

type Params = { params: Promise<{ id: string }> }
const Id = z.string().uuid()
const Assignment = z.object({ supervisor_id: Id.nullable() })
const privateHeaders = { 'Cache-Control': 'private, no-store' }

function failure(code: string, message: string, status: number) {
  return NextResponse.json({ code, error: code, message }, { status, headers: privateHeaders })
}

function dbFailure(error: { code?: string }) {
  if (error.code === '42501') return failure('forbidden', 'Solo un administrador puede administrar el equipo', 403)
  if (error.code === 'C0030') return failure('support_not_found', 'No se encontró esta cuenta de Soporte', 404)
  if (error.code === 'C0031') return failure('support_inactive', 'La cuenta de Soporte está suspendida', 400)
  if (error.code === 'C0032') return failure('invalid_supervisor', 'Elige un supervisor activo', 400)
  return failure('db_error', 'No se pudo actualizar o consultar el supervisor', 500)
}

export async function GET(request: Request, ctx: Params) {
  const auth = await requirePermission(['admin.viewAccounts'], request)
  if ('error' in auth) return auth.error
  if (auth.user.role_key !== 'admin') return dbFailure({ code: '42501' })

  const id = Id.safeParse((await ctx.params).id)
  if (!id.success) return failure('validation_failed', 'La cuenta no es válida', 400)

  try {
    const { data, error } = await createSupabaseAdminClient().rpc('support_supervisor_for', {
      p_actor: auth.user.id, p_support: id.data,
    })
    if (error) return dbFailure(error)
    return NextResponse.json({ data: { supervisor_id: data ?? null } }, { headers: privateHeaders })
  } catch {
    return dbFailure({})
  }
}

export async function PATCH(request: Request, ctx: Params) {
  const auth = await requirePermission(['admin.assignRole'], request)
  if ('error' in auth) return auth.error
  if (auth.user.role_key !== 'admin') return dbFailure({ code: '42501' })

  const id = Id.safeParse((await ctx.params).id)
  if (!id.success) return failure('validation_failed', 'La cuenta no es válida', 400)
  const parsed = await parseJson(request, Assignment)
  if ('error' in parsed) return parsed.error

  try {
    const { data, error } = await createSupabaseAdminClient().rpc('set_support_supervisor', {
      p_actor: auth.user.id, p_support: id.data, p_supervisor: parsed.data.supervisor_id,
    })
    if (error) return dbFailure(error)
    return NextResponse.json({ data: { supervisor_id: data ?? null } }, { headers: privateHeaders })
  } catch {
    return dbFailure({})
  }
}
