import { createSupabaseAdminClient } from '@/lib/supabase/admin'

import { directory, provision } from '@/services/private-auth/repository'
import { runtimePool } from '@/services/private-auth/pool'
import { hashPassword, passwordProblem } from '@/services/private-auth/crypto'

export interface UserWithProfile {
  id: string
  email: string | null
  display_name: string | null
  /** Self-set contact number (profile page). Display only. */
  phone: string | null
  /** Legacy column, still constrained to the three shipped slugs. */
  role: 'admin' | 'supervisor' | 'soporte'
  /** Source of truth: slug of the role in public.roles (R2). */
  role_key: string
  avatar_url: string | null
  suspended_at: string | null
  deleted_at: string | null
  created_at: string | null
  last_sign_in_at: string | null
}

export interface UserTicketCounts {
  open_count: number
  closed_count: number
  total_count: number
}

export class UserValidationError extends Error {
  status: number
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.status = 400
  }
}

export async function listUsers(): Promise<UserWithProfile[]> {
  const admin = createSupabaseAdminClient()
  const [{ data: profileRows, error: pErr }, { data: userList, error: uErr }] =
    await Promise.all([
      admin
        .from('profiles')
        .select('id, role, role_key, display_name, phone, avatar_url, suspended_at, deleted_at')
        .order('display_name', { ascending: true }),
      directory().then(users => ({data:{users},error:null})),
    ])
  if (pErr) throw pErr
  if (uErr) throw uErr

  const profileById = new Map(
    ((profileRows ?? []) as { id: string; role: string | null; role_key: string | null; display_name: string | null; phone: string | null; avatar_url: string | null; suspended_at: string | null; deleted_at: string | null }[]).map(
      (p) => [p.id, p],
    ),
  )
  return userList.users.map((u) => {
    const p = profileById.get(u.id)
    const legacyRole = (p?.role as UserWithProfile['role']) ?? 'soporte'
    return {
      id: u.id,
      email: u.email ?? null,
      display_name: p?.display_name ?? null,
      phone: p?.phone ?? null,
      role: legacyRole,
      role_key: p?.role_key ?? legacyRole,
      avatar_url: p?.avatar_url ?? null,
      suspended_at: p?.suspended_at ?? null,
      deleted_at: p?.deleted_at ?? null,
      created_at: u.created_at ?? null,
      last_sign_in_at: u.last_sign_in_at ?? null,
    }
  })
}

export async function findUserOrThrow(id: string): Promise<UserWithProfile> {
  const admin = createSupabaseAdminClient()
  const { data: profile, error: pErr } = await admin
    .from('profiles')
    .select('id, role, role_key, display_name, phone, avatar_url, suspended_at, deleted_at')
    .eq('id', id)
    .maybeSingle<{
      id: string
      role: UserWithProfile['role']
      role_key: string | null
      display_name: string | null
      phone: string | null
      avatar_url: string | null
      suspended_at: string | null
      deleted_at: string | null
    }>()
  if (pErr) throw pErr

  const { data, error } = await directory(id)
    .then(([user]) => { if (!user) throw new UserValidationError('user_not_enrolled','Cuenta no inscrita'); return {data:{user},error:null} })
  if (error) throw error
  const legacyRole = profile?.role ?? 'soporte'
  return {
    id: data.user.id,
    email: data.user.email ?? null,
    display_name: profile?.display_name ?? null,
    phone: profile?.phone ?? null,
    role: legacyRole,
    role_key: profile?.role_key ?? legacyRole,
    avatar_url: profile?.avatar_url ?? null,
    suspended_at: profile?.suspended_at ?? null,
    deleted_at: profile?.deleted_at ?? null,
    created_at: data.user.created_at ?? null,
    last_sign_in_at: data.user.last_sign_in_at ?? null,
  }
}

export interface AssignableAgent {
  id: string
  display_name: string | null
  role: UserWithProfile['role']
  role_key: string
}

/**
 * Minimal agent list for assignee pickers (ticket assignee, conversation
 * owner). Only accounts that can actually take work: not suspended, not
 * deleted. Deliberately omits email and activity metadata so a non-admin can
 * populate a dropdown without seeing account details (R1).
 */
export async function listAssignableAgents(): Promise<AssignableAgent[]> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('profiles')
    .select('id, display_name, role, role_key')
    .is('suspended_at', null)
    .is('deleted_at', null)
    .order('display_name', { ascending: true })

  if (error) throw error
  return ((data ?? []) as AssignableAgent[]).map((a) => ({
    id: a.id,
    display_name: a.display_name,
    role: a.role,
    role_key: a.role_key ?? a.role,
  }))
}

export async function searchUsers(query: string): Promise<UserWithProfile[]> {
  if (!query.trim()) return []
  const admin = createSupabaseAdminClient()
  const all = await listUsers()
  const needle = query.toLowerCase()
  return all.filter((u) => {
    if (u.deleted_at) return false
    const e = u.email?.toLowerCase() ?? ''
    const d = u.display_name?.toLowerCase() ?? ''
    return e.includes(needle) || d.includes(needle)
  })
}

export async function getUserTicketCounts(id: string): Promise<UserTicketCounts> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('tickets')
    .select('status')
    .eq('assigned_to', id)
  if (error) throw error
  const rows = (data ?? []) as { status: 'open' | 'in_progress' | 'closed' }[]
  const open = rows.filter((r) => r.status !== 'closed').length
  const closed = rows.filter((r) => r.status === 'closed').length
  return {
    open_count: open,
    closed_count: closed,
    total_count: rows.length,
  }
}

export interface UserUpdateInput {
  /** Slug of the target role. Accepts shipped keys and custom ones. */
  role?: string
  suspend?: boolean
  display_name?: string
}

/**
 * Admin-only mutations on a profile. Guard rails:
 *   - cannot suspend yourself (would lock the workspace)
 *   - cannot move yourself off `admin` (would lock the workspace)
 *   - cannot change the role of a deleted user
 *   - the target role must exist
 *
 * Writing `role_key` is the source of truth (R2). The legacy `role` column is
 * kept in sync only for the three shipped slugs, because it still has a check
 * constraint in the schema and role_color_settings keys off it.
 *
 * Suspended/deleted users are rejected at the auth boundary (getCurrentUser)
 * on the next API call.
 */
export async function updateUser(
  id: string,
  patch: UserUpdateInput,
  actorId: string,
): Promise<UserWithProfile> {
  if (id === actorId && patch.suspend === true) {
    throw new UserValidationError('self_suspend', 'No puedes suspenderte a ti mismo')
  }
  if (id === actorId && patch.role && patch.role !== 'admin') {
    throw new UserValidationError('self_demote', 'No puedes degradarte a ti mismo')
  }

  const admin = createSupabaseAdminClient()
  const before = await findUserOrThrow(id)
  if (before.deleted_at) {
    throw new UserValidationError('user_deleted', 'User is deleted')
  }

  // What changes, resolved BEFORE the write so the write is a single call.
  const change: {
    role_key?: string
    legacy_role?: string
    suspend?: boolean
    display_name?: string
  } = {}

  if (patch.role !== undefined && patch.role !== before.role_key) {
    const { data: role } = await admin
      .from('roles')
      .select('key, is_system')
      .eq('key', patch.role)
      .maybeSingle<{ key: string; is_system: boolean }>()
    if (!role) {
      throw new UserValidationError('role_not_found', `El rol "${patch.role}" no existe`)
    }
    change.role_key = role.key
    // Only the shipped slugs may be mirrored into the legacy constrained
    // column; a custom role has no value that would pass the check.
    if (role.is_system && (role.key === 'admin' || role.key === 'supervisor' || role.key === 'soporte')) {
      change.legacy_role = role.key
    }
  }
  if (patch.suspend !== undefined) {
    const wantsSuspended = patch.suspend
    const isSuspended = before.suspended_at !== null
    if (wantsSuspended !== isSuspended) {
      change.suspend = wantsSuspended
    }
  }
  if (patch.display_name !== undefined) {
    change.display_name = patch.display_name.trim()
  }

  if (Object.keys(change).length === 0) {
    return before
  }

  // The write goes through `admin_update_profile`: the change AND its audit
  // entry land in the same transaction. Two separate calls would leave a role
  // changed with no trail whenever the second one failed.
  const { error } = await admin.rpc('admin_update_profile', {
    p_profile_id: id,
    p_role_key: change.role_key ?? null,
    p_suspend: change.suspend ?? null,
    p_display_name: change.display_name ?? null,
    p_actor: actorId,
  })
  if (error) throw error

  return {
    ...before,
    ...(change.role_key !== undefined ? { role_key: change.role_key } : {}),
    ...(change.legacy_role !== undefined ? { role: change.legacy_role } : {}),
    ...(change.suspend !== undefined
      ? {
          suspended_at: change.suspend ? new Date().toISOString() : null,
        }
      : {}),
    ...(change.display_name !== undefined ? { display_name: change.display_name } : {}),
  } as UserWithProfile
}

/**
 * Sets an existing account's password to an absolute value (no old password
 * required). The API route gates this on `admin.changePassword`; the SQL
 * entrypoint is security-definer so `crm_auth_runtime` can write the hash.
 * Advances the credential version via the `crm_credential_rotation` trigger,
 * invalidating all existing sessions for the account.
 */
export async function changeUserPassword(
  id: string,
  password: string,
  actorId: string,
): Promise<void> {
  const problem = passwordProblem(password)
  if (problem) throw new UserValidationError('weak_password', problem)
  const phc = await hashPassword(password)
  try {
    await runtimePool().query('select crm_identity.admin_set_password($1,$2)', [id, phc])
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'P0001') {
      throw new UserValidationError('not_found', 'Usuario no encontrado o no elegible')
    }
    throw new UserValidationError('change_unavailable', 'No se pudo cambiar la contraseña. Revisa e intenta de nuevo.')
  }
}

export interface CreateUserInput {
  email: string
  /** Temporary password the user can change after signing in. */
  password: string
  display_name?: string | null
  /** Slug of the role to grant. Defaults to the least-privileged shipped role. */
  role_key?: string
}

/**
 * Creates an account AND its profile.
 *
 * ONE transaction: `crm_identity.create_account` writes the account in
 * `crm_identity.users` and the row in `public.profiles` with the same UUID.
 * There is no trigger and no second step — a half-created account (an
 * identity without a profile, or a profile without a credential) is
 * impossible, because both rows leave in the same statement.
 *
 * The role is resolved BEFORE the write: an unknown slug must fail without
 * having created anything. The slug that reaches the database is the one the
 * catalogue knows; the legacy mirrored column only accepts the shipped
 * system roles, and a custom role leaves that column alone.
 *
 * The actor's own session travels with the call (`sessionDigest`): the SQL
 * function checks it and re-checks the permissions (`admin.createUser`, and
 * `admin.assignRole` for a non-default role) server-side. A route that
 * checked only in the application would let anyone who reached the database
 * directly provision an admin.
 */
export async function createUser(
  input: CreateUserInput,
  actorId: string,
  sessionDigest?: string,
): Promise<UserWithProfile> {
  const admin = createSupabaseAdminClient()
  const email = input.email.trim().toLowerCase()
  const roleKey = input.role_key ?? 'soporte'
  const name = input.display_name?.trim() ?? ''

  // Resolve the role before touching Auth: creating the identity first and
  // discovering the role slug is wrong afterwards leaves the same orphan.
  const { data: role } = await admin
    .from('roles')
    .select('key, is_system')
    .eq('key', roleKey)
    .maybeSingle<{ key: string; is_system: boolean }>()
  if (!role) {
    throw new UserValidationError('role_not_found', `El rol "${roleKey}" no existe`)
  }

  if (process.env.CRM_PRIVATE_PROVISIONING !== 'enabled') {
    throw new UserValidationError('enrollment_required','Las altas privadas aún no están habilitadas')
  }
  if (!sessionDigest) throw new UserValidationError('session_required','Sesión privada requerida')
  const problem = passwordProblem(input.password)
  if (problem) throw new UserValidationError('weak_password', problem)
  const phc = await hashPassword(input.password)
  try {
    const newId = await provision(sessionDigest,email,phc,name,role.key)
    return await findUserOrThrow(newId)
  } catch (error) {
    const code = (error as {code?:string}).code
    if (code==='23505') throw new UserValidationError('email_taken','Ya existe una cuenta con ese email')
    if (code==='42501') { const e = new UserValidationError('forbidden','Permisos insuficientes'); e.status=403; throw e }
    throw new UserValidationError('creation_unavailable','No se pudo confirmar el alta. Revisa la lista antes de reintentar.')
  }
}

export interface OwnProfilePatch {
  display_name?: string
  phone?: string | null
}

/**
 * Self-service profile edit (the profile page).
 *
 * Scoped to exactly two fields on purpose. Anything else about an account —
 * role, suspension — is an admin decision, so it is not reachable from here
 * even though the same table holds it. Narrowing the write at the type level
 * is what keeps a future field from being added to this function by accident.
 *
 * Both values are normalized to '' / null rather than rejected when empty:
 * "I don't want to publish my number" is a legitimate answer, not an error.
 */
export async function updateOwnProfile(
  id: string,
  patch: OwnProfilePatch,
): Promise<Pick<UserWithProfile, 'id' | 'display_name' | 'phone'>> {
  const admin = createSupabaseAdminClient()
  const update: Record<string, unknown> = {}

  if (patch.display_name !== undefined) {
    update.display_name = patch.display_name.trim().slice(0, 120)
  }
  if (patch.phone !== undefined) {
    const digits = patch.phone?.replace(/[^\d+\s()-]/g, '').trim() ?? ''
    update.phone = digits === '' ? null : digits.slice(0, 40)
  }

  if (Object.keys(update).length > 0) {
    const { error } = await admin.from('profiles').update(update).eq('id', id)
    if (error) throw error
  }

  const { data: profile, error } = await admin
    .from('profiles')
    .select('display_name, phone')
    .eq('id', id)
    .maybeSingle<{ display_name: string | null; phone: string | null }>()
  if (error) throw error

  return {
    id,
    display_name: profile?.display_name ?? null,
    phone: profile?.phone ?? null,
  }
}