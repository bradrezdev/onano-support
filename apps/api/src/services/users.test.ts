import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { UserWithProfile } from './users'

// ---------------------------------------------------------------------------
// Supabase query mock. Reused across service tests.
// ---------------------------------------------------------------------------

type Response = { data: unknown; error?: unknown }
type Op = { op: string; args: unknown[] }

class QueryMock {
  ops: Op[] = []
  payload: Response = { data: null, error: null }

  private record(op: string, args: unknown[]): this {
    this.ops.push({ op, args })
    return this
  }
  select(...args: unknown[]) { return this.record('select', args) }
  eq(col: string, val: unknown) { return this.record('eq', [col, val]) }
  order(col: string, opts?: unknown) { return this.record('order', [col, opts]) }
  update(rows: unknown) { return this.record('update', [rows]) }
  insert(rows: unknown) { return this.record('insert', [rows]) }
  maybeSingle(): Promise<Response> { return Promise.resolve(this.payload) }
  single(): Promise<Response> {
    const d = Array.isArray(this.payload.data) ? this.payload.data[0] : this.payload.data
    return Promise.resolve({ ...this.payload, data: d })
  }
  then<T>(onFulfilled: (v: Response) => T): Promise<T> {
    return Promise.resolve(this.payload).then(onFulfilled)
  }
}

const mockAdmin: any = {
  from: vi.fn((): QueryMock => new QueryMock()),
  rpc: vi.fn(),
}

// The private identity directory is the only account source now.
const mockDirectory = vi.hoisted(() => vi.fn())
const mockProvision = vi.hoisted(() => vi.fn())
vi.mock('@/services/private-auth/repository', () => ({
  directory: mockDirectory,
  provision: mockProvision,
}))

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: () => mockAdmin,
}))

const users = await import('./users')

beforeEach(() => {
  mockAdmin.from.mockReset()
  mockAdmin.from.mockImplementation((): QueryMock => new QueryMock())
  mockAdmin.rpc.mockReset()
  mockAdmin.rpc.mockResolvedValue({ data: null, error: null })
  mockDirectory.mockReset()
  mockDirectory.mockResolvedValue([])
  mockProvision.mockReset()
  vi.stubEnv('CRM_PRIVATE_PROVISIONING', 'enabled')
})

afterEach(() => vi.unstubAllEnvs())

function makeProfile(overrides: Partial<UserWithProfile> = {}): UserWithProfile {
  return {
    id: 'u-1',
    email: 'a@b.com',
    display_name: 'Alice',
    phone: null,
    role: 'admin',
    role_key: 'admin',
    avatar_url: null,
    suspended_at: null,
    deleted_at: null,
    created_at: '2026-01-01T00:00:00Z',
    last_sign_in_at: null,
    ...overrides,
  }
}

// findUserOrThrow resolves the profile from `profiles` and the account from the
// private directory. We mock both: a profile from `profiles` and one private
// entry.
function setUpFindUser(profile: UserWithProfile | null) {
  const profileQ = new QueryMock()
  profileQ.payload = { data: profile, error: null }
  mockAdmin.from.mockReturnValueOnce(profileQ)
  mockDirectory.mockResolvedValueOnce(
    profile
      ? [{
          id: profile.id,
          email: profile.email,
          created_at: profile.created_at,
          last_sign_in_at: profile.last_sign_in_at,
        }]
      : [],
  )
}

// ---------------------------------------------------------------------------
// updateUser — guards
// ---------------------------------------------------------------------------

describe('updateUser — self-action guards', () => {
  it('refuses to suspend yourself (would lock the workspace)', async () => {
    await expect(
      users.updateUser('u-1', { suspend: true }, 'u-1'),
    ).rejects.toMatchObject({ code: 'self_suspend' })
    expect(mockAdmin.from).not.toHaveBeenCalled()
    expect(mockDirectory).not.toHaveBeenCalled()
  })

  it('refuses to demote yourself to a non-admin role', async () => {
    for (const role of ['supervisor', 'soporte'] as const) {
      await expect(
        users.updateUser('u-1', { role }, 'u-1'),
      ).rejects.toMatchObject({ code: 'self_demote' })
    }
    expect(mockAdmin.from).not.toHaveBeenCalled()
  })

  it('locks every self-role-change that lands on a non-admin role (anti-lockout by design)', async () => {
    // Even a self-promotion from soporte → supervisor is blocked: any self
    // role change away from admin could be used to lock the workspace.
    const before = makeProfile({ id: 'u-1', role: 'soporte' })
    setUpFindUser(before)
    await expect(
      users.updateUser('u-1', { role: 'supervisor' }, 'u-1'),
    ).rejects.toMatchObject({ code: 'self_demote' })
    expect(mockAdmin.from).not.toHaveBeenCalled()
  })
})

describe('updateUser — deleted-user guard', () => {
  it('refuses to mutate a deleted user', async () => {
    const before = makeProfile({ id: 'u-2', deleted_at: '2026-02-01T00:00:00Z' })
    setUpFindUser(before)
    await expect(
      users.updateUser('u-2', { role: 'soporte' }, 'u-1'),
    ).rejects.toMatchObject({ code: 'user_deleted' })
    expect(mockAdmin.from).not.toHaveBeenCalledWith()
  })
})

// ---------------------------------------------------------------------------
// updateUser — happy path / no-op / mutations
// ---------------------------------------------------------------------------

describe('updateUser — mutations', () => {
  it('changes role when patch differs from current', async () => {
    const before = makeProfile({ id: 'u-2', role: 'soporte', role_key: 'soporte' })
    setUpFindUser(before)
    // The role lookup happens before the update (R2: the slug must exist).
    const roleQ = new QueryMock()
    roleQ.payload = { data: { key: 'supervisor', is_system: true }, error: null }
    mockAdmin.from.mockReturnValueOnce(roleQ)

    const out = await users.updateUser('u-2', { role: 'supervisor' }, 'u-1')
    expect(out.role_key).toBe('supervisor')
    // One transactional call carries the change AND writes its audit entry.
    expect(mockAdmin.rpc).toHaveBeenCalledWith('admin_update_profile', {
      p_profile_id: 'u-2',
      p_role_key: 'supervisor',
      p_suspend: null,
      p_display_name: null,
      p_actor: 'u-1',
    })
    // A shipped role mirrors into the legacy column too; that mirroring is
    // decided in SQL, where the CHECK constraint lives.
    expect(out.role).toBe('supervisor')
  })

  it('passes only the slug for a custom role, leaving the legacy column to SQL', async () => {
    const before = makeProfile({ id: 'u-2', role: 'soporte', role_key: 'soporte' })
    setUpFindUser(before)
    const roleQ = new QueryMock()
    roleQ.payload = { data: { key: 'auditor', is_system: false }, error: null }
    mockAdmin.from.mockReturnValueOnce(roleQ)

    await users.updateUser('u-2', { role: 'auditor' }, 'u-1')
    // A custom slug cannot pass the legacy check constraint, so SQL leaves
    // that column alone. role_key is the source of truth.
    expect(mockAdmin.rpc).toHaveBeenCalledWith(
      'admin_update_profile',
      expect.objectContaining({ p_role_key: 'auditor' }),
    )
  })

  it('rejects a role that does not exist', async () => {
    const before = makeProfile({ id: 'u-2', role: 'soporte', role_key: 'soporte' })
    setUpFindUser(before)
    const roleQ = new QueryMock()
    roleQ.payload = { data: null, error: null }
    mockAdmin.from.mockReturnValueOnce(roleQ)

    await expect(users.updateUser('u-2', { role: 'ghost' }, 'u-1')).rejects.toMatchObject({
      code: 'role_not_found',
    })
    expect(mockAdmin.rpc).not.toHaveBeenCalled()
  })

  it('does not write when role patch equals current role', async () => {
    const before = makeProfile({ id: 'u-2', role: 'admin', role_key: 'admin' })
    setUpFindUser(before)
    // No write expected; if it were, the rpc mock would record it.
    const out = await users.updateUser('u-2', { role: 'admin' }, 'u-1')
    expect(out.id).toBe('u-2')
    expect(mockAdmin.rpc).not.toHaveBeenCalled()
  })

  it('suspends user when patch.suspend is true and user is currently active', async () => {
    const before = makeProfile({ id: 'u-2', suspended_at: null })
    setUpFindUser(before)

    const out = await users.updateUser('u-2', { suspend: true }, 'u-1')
    expect(out.suspended_at).toBeTruthy()
    expect((out as unknown as Record<string, unknown>).suspended_by).toBe('u-1')
    expect(mockAdmin.rpc).toHaveBeenCalledWith(
      'admin_update_profile',
      expect.objectContaining({ p_suspend: true, p_actor: 'u-1' }),
    )
  })

  it('reactivates user when patch.suspend is false and user is currently suspended', async () => {
    const before = makeProfile({ id: 'u-2', suspended_at: '2026-01-15T00:00:00Z' })
    setUpFindUser(before)

    const out = await users.updateUser('u-2', { suspend: false }, 'u-1')
    expect(out.suspended_at).toBeNull()
    expect(mockAdmin.rpc).toHaveBeenCalledWith(
      'admin_update_profile',
      expect.objectContaining({ p_suspend: false }),
    )
  })

  it('does not write when suspension state already matches', async () => {
    const before = makeProfile({ id: 'u-2', suspended_at: null })
    setUpFindUser(before)
    const out = await users.updateUser('u-2', { suspend: false }, 'u-1')
    expect(out.id).toBe('u-2')
    expect(mockAdmin.rpc).not.toHaveBeenCalled()
  })

  it('trims display_name on patch', async () => {
    const before = makeProfile({ id: 'u-2', display_name: 'Alice' })
    setUpFindUser(before)

    const out = await users.updateUser('u-2', { display_name: '  Alice Cooper  ' }, 'u-1')
    expect(out.display_name).toBe('Alice Cooper')
    expect(mockAdmin.rpc).toHaveBeenCalledWith(
      'admin_update_profile',
      expect.objectContaining({ p_display_name: 'Alice Cooper' }),
    )
  })

  it('propagates Supabase errors from the transactional write', async () => {
    const before = makeProfile({ id: 'u-2', role: 'soporte', role_key: 'soporte' })
    setUpFindUser(before)
    const roleQ = new QueryMock()
    roleQ.payload = { data: { key: 'admin', is_system: true }, error: null }
    mockAdmin.from.mockReturnValueOnce(roleQ)
    mockAdmin.rpc.mockResolvedValue({ data: null, error: { message: 'db down' } })
    await expect(
      users.updateUser('u-2', { role: 'admin' }, 'u-1'),
    ).rejects.toBeDefined()
  })
})

// ---------------------------------------------------------------------------
// searchUsers
// ---------------------------------------------------------------------------

describe('searchUsers', () => {
  it('returns [] for empty/whitespace query', async () => {
    expect(await users.searchUsers('')).toEqual([])
    expect(await users.searchUsers('   ')).toEqual([])
    expect(mockDirectory).not.toHaveBeenCalled()
  })

  it('filters by email or display_name (case-insensitive)', async () => {
    // listUsers internally issues the profiles query + the private directory.
    const profileRows = [
      { id: 'u-1', role: 'admin', display_name: 'Alice Cooper', avatar_url: null, suspended_at: null, deleted_at: null },
      { id: 'u-2', role: 'soporte', display_name: 'Bob Marley', avatar_url: null, suspended_at: null, deleted_at: null },
      { id: 'u-3', role: 'soporte', display_name: 'Alice Smith', avatar_url: null, suspended_at: null, deleted_at: '2026-02-01T00:00:00Z' },
    ]
    const profilesQ = new QueryMock()
    profilesQ.payload = { data: profileRows, error: null }
    mockAdmin.from.mockReturnValueOnce(profilesQ)
    mockDirectory.mockResolvedValueOnce([
      { id: 'u-1', email: 'alice.c@example.com', created_at: null, last_sign_in_at: null },
      { id: 'u-2', email: 'bob@example.com', created_at: null, last_sign_in_at: null },
      { id: 'u-3', email: 'alice.s@example.com', created_at: null, last_sign_in_at: null },
    ])
    const out = await users.searchUsers('alice')
    expect(out.map((u) => u.id).sort()).toEqual(['u-1']) // u-3 is deleted, excluded
  })

  it('excludes deleted users from results', async () => {
    const profileRows = [
      { id: 'u-1', role: 'soporte', display_name: 'Deleted Alice', avatar_url: null, suspended_at: null, deleted_at: '2026-02-01T00:00:00Z' },
    ]
    const profilesQ = new QueryMock()
    profilesQ.payload = { data: profileRows, error: null }
    mockAdmin.from.mockReturnValueOnce(profilesQ)
    mockDirectory.mockResolvedValueOnce([
      { id: 'u-1', email: 'x@example.com', created_at: null, last_sign_in_at: null },
    ])
    const out = await users.searchUsers('alice')
    expect(out).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// createUser — one atomic private provisioning, never a half account
// ---------------------------------------------------------------------------

describe('createUser', () => {
  function roleQ(key: string, isSystem = false) {
    const q = new QueryMock()
    q.payload = { data: { key, is_system: isSystem }, error: null }
    return q
  }
  // The account and its profile are created by crm_identity.create_account in
  // one transaction, so the service only resolves the role and reads back.
  function profileQ(profile: UserWithProfile | null) {
    const q = new QueryMock()
    q.payload = { data: profile, error: null }
    return q
  }
  const password = 'Aa1!nuevo1234'

  it('provisions the account and its profile in one private transaction', async () => {
    mockAdmin.from.mockReturnValueOnce(roleQ('soporte', true))
    mockProvision.mockResolvedValueOnce('new-1')
    mockAdmin.from.mockReturnValueOnce(
      profileQ(makeProfile({ id: 'new-1', email: 'nuevo@x.com', role: 'soporte', role_key: 'soporte', display_name: 'Nueva' })),
    )
    mockDirectory.mockResolvedValueOnce([
      { id: 'new-1', email: 'nuevo@x.com', created_at: '2026-01-01', last_sign_in_at: null },
    ])

    const out = await users.createUser(
      { email: '  Nuevo@X.com ', password, display_name: ' Nueva ' },
      'admin-1',
      'session-digest',
    )

    expect(out.id).toBe('new-1')
    expect(out.email).toBe('nuevo@x.com') // lowercased + trimmed
    expect(out.role_key).toBe('soporte')
    expect(mockProvision).toHaveBeenCalledWith(
      'session-digest',
      'nuevo@x.com',
      expect.stringMatching(/^\$argon2id\$/),
      'Nueva',
      'soporte',
    )
  })

  it('refuses to provision without an active private session', async () => {
    mockAdmin.from.mockReturnValueOnce(roleQ('soporte', true))
    await expect(
      users.createUser({ email: 'x@y.com', password }, 'admin-1'),
    ).rejects.toMatchObject({ code: 'session_required' })
    expect(mockProvision).not.toHaveBeenCalled()
  })

  it('refuses a password that breaks the policy', async () => {
    mockAdmin.from.mockReturnValueOnce(roleQ('soporte', true))
    await expect(
      users.createUser({ email: 'x@y.com', password: 'corta1A!' }, 'admin-1', 'session-digest'),
    ).rejects.toMatchObject({ code: 'weak_password' })
    expect(mockProvision).not.toHaveBeenCalled()
  })

  it('rejects an unknown role before creating anything', async () => {
    const missing = new QueryMock()
    missing.payload = { data: null, error: null }
    mockAdmin.from.mockReturnValueOnce(missing)

    await expect(
      users.createUser(
        { email: 'x@y.com', password, role_key: 'inventado' },
        'admin-1',
        'session-digest',
      ),
    ).rejects.toMatchObject({ code: 'role_not_found' })

    expect(mockProvision).not.toHaveBeenCalled()
  })

  it('maps an already-registered email to email_taken, not a 500', async () => {
    mockAdmin.from.mockReturnValueOnce(roleQ('soporte', true))
    mockProvision.mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: '23505' }))

    await expect(
      users.createUser({ email: 'dupe@x.com', password }, 'admin-1', 'session-digest'),
    ).rejects.toMatchObject({ code: 'email_taken' })
  })
})

// ---------------------------------------------------------------------------
// updateOwnProfile — two fields, nothing else
// ---------------------------------------------------------------------------

describe('updateOwnProfile', () => {
  it('normalizes an empty phone to null rather than rejecting it', async () => {
    const upd = new QueryMock()
    upd.payload = { data: null, error: null }
    const read = new QueryMock()
    read.payload = { data: { display_name: 'Ana', phone: null }, error: null }
    mockAdmin.from.mockReturnValueOnce(upd).mockReturnValueOnce(read)

    const out = await users.updateOwnProfile('u-1', { phone: '   ' })
    expect(out.phone).toBeNull()
    const row = upd.ops.find((o) => o.op === 'update')!.args[0] as Record<string, unknown>
    expect(row.phone).toBeNull()
  })

  it('strips letters out of the phone and keeps the digits', async () => {
    const upd = new QueryMock()
    upd.payload = { data: null, error: null }
    const read = new QueryMock()
    read.payload = { data: { display_name: 'Ana', phone: '+52 555 1234567' }, error: null }
    mockAdmin.from.mockReturnValueOnce(upd).mockReturnValueOnce(read)

    await users.updateOwnProfile('u-1', { phone: 'llama a +52 555 1234567' })
    const row = upd.ops.find((o) => o.op === 'update')!.args[0] as Record<string, unknown>
    expect(row.phone).toBe('+52 555 1234567')
  })

  it('writes nothing when the patch is empty', async () => {
    const read = new QueryMock()
    read.payload = { data: { display_name: 'Ana', phone: null }, error: null }
    mockAdmin.from.mockReturnValueOnce(read)

    await users.updateOwnProfile('u-1', {})
    const q = mockAdmin.from.mock.results[0]!.value as QueryMock
    expect(q.ops.find((o) => o.op === 'update')).toBeUndefined()
  })
})
