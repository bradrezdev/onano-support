import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireUser, requirePermission } from '@/lib/auth'
import type { Permission } from '@/lib/permissions'
import { parseJson } from '@/lib/validate'
import {
  findUserOrThrow,
  getUserTicketCounts,
  updateUser,
  changeUserPassword,
  UserValidationError,
} from '@/services/users'

type Params = { params: Promise<{ id: string }> }

const UserPatchBody = z.object({
  /** Any slug from public.roles — shipped or custom (R2). */
  role: z.string().min(1).max(31).regex(/^[a-z][a-z0-9_]*$/).optional(),
  suspend: z.boolean().optional(),
  display_name: z.string().min(0).max(120).optional(),
  /** Absolute new password (no old password required). Admin-only. */
  password: z.string().min(10).max(50).optional(),
})

export async function GET(request: Request, ctx: Params) {
  const auth = await requirePermission(['admin.viewAccounts'], request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  try {
    const [user, counts] = await Promise.all([
      findUserOrThrow(id),
      getUserTicketCounts(id),
    ])
    return NextResponse.json({ data: { ...user, ...counts } })
  } catch (err) {
    const e = err as { code?: string; message?: string }
    if (e.code === 'user_not_found' || e.code === 'user_not_enrolled' || e.message?.includes('not found')) {
      return NextResponse.json(
        { code: 'not_found', error: 'not_found', message: 'User not found' },
        { status: 404 },
      )
    }
    return NextResponse.json(
      { code: 'db_error', error: 'db_error', message: e.message ?? 'Unknown' },
      { status: 500 },
    )
  }
}

export async function PATCH(request: Request, ctx: Params) {
  const auth = await requireUser(request)
  if ('error' in auth) return auth.error
  const { id } = await ctx.params

  const parsed = await parseJson(request, UserPatchBody)
  if ('error' in parsed) return parsed.error

  // The patch can change a role, suspend someone, edit the display name, or
  // set a password — and those are separate powers. Requiring the union would
  // let someone with only `admin.suspendUser` also rewrite roles. Require
  // exactly what was asked.
  const needed: Permission[] = []
  if (parsed.data.role !== undefined) needed.push('admin.assignRole')
  if (parsed.data.suspend !== undefined) needed.push('admin.suspendUser')
  if (parsed.data.display_name !== undefined) needed.push('admin.editAccount')
  if (parsed.data.password !== undefined) needed.push('admin.changePassword')
  if (needed.length === 0) {
    return NextResponse.json(
      { code: 'no_fields', error: 'no_fields', message: 'No se envió ningún campo para actualizar' },
      { status: 400 },
    )
  }

  const held = auth.user.permissions
  const denied = needed.filter((p) => !held.includes(p))
  if (denied.length > 0) {
    return NextResponse.json(
      {
        code: 'forbidden',
        error: 'forbidden',
        message: `Requires permission: ${denied.join(', ')}`,
        required: denied,
      },
      { status: 403 },
    )
  }

  try {
    if (parsed.data.password !== undefined) {
      await changeUserPassword(id, parsed.data.password, auth.user.id)
      const updated = await findUserOrThrow(id)
      return NextResponse.json({ data: updated })
    }
    const updated = await updateUser(id, parsed.data, auth.user.id)
    return NextResponse.json({ data: updated })
  } catch (err) {
    if (err instanceof UserValidationError) {
      const status =
        err.code === 'change_unavailable' ? 503 : err.code === 'not_found' ? 404 : err.code === 'self_suspend' || err.code === 'self_demote' ? 409 : 400
      return NextResponse.json(
        { code: err.code, error: err.code, message: err.message },
        { status },
      )
    }
    return NextResponse.json(
      { code: 'db_error', error: 'db_error', message: (err as Error).message },
      { status: 500 },
    )
  }
}
