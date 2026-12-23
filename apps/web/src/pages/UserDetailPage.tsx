import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Check, ChevronDown, Pause, Play } from 'lucide-react'
import clsx from 'clsx'
import { api, ApiError } from '@/lib/api'
import { canWith } from '@/lib/permissions'
import { passwordPolicyMessage } from '@/lib/password-policy'
import { useAuthStore } from '@/stores/auth'
import type { UserWithCounts } from '@/lib/users'
import type { Role } from '@/lib/roles'
import { useToast } from '@/components/ui/Toast'
import { useAppConfirm } from '@/components/ui/ConfirmDialog'

type RoleOption = Pick<Role, 'key' | 'name'>

interface Ticket {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  assigned_to: string | null
  theme_id: string | null
  flow_id: string | null
  updated_at: string
}

export default function UserDetailPage() {
  const { id = '' } = useParams<{ id: string }>()
  const profile = useAuthStore((s) => s.profile)
  const canAssignRole = canWith(profile, 'admin.assignRole')
  const canSuspend = canWith(profile, 'admin.suspendUser')
  const canChangePassword = canWith(profile, 'admin.changePassword')
  const toast = useToast()
  const confirmAction = useAppConfirm()
  const isSelf = profile?.id === id

  const [user, setUser] = useState<UserWithCounts | null>(null)
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [roles, setRoles] = useState<RoleOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [cpOpen, setCpOpen] = useState(false)
  const [cpBusy, setCpBusy] = useState(false)
  const [cpError, setCpError] = useState<string | null>(null)
  const [cpPassword, setCpPassword] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (cpOpen) {
      dialogRef.current?.showModal()
      setCpPassword('')
      setCpError(null)
    } else {
      dialogRef.current?.close()
    }
  }, [cpOpen])

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const [u, t, r] = await Promise.all([
        api.get<{ data: UserWithCounts }>(`/api/users/${id}`),
        api.get<{ data: Ticket[] }>(`/api/tickets?assigned_to=${id}&limit=50`),
        api.get<{ data: RoleOption[] }>('/api/roles'),
      ])
      setUser(u.data)
      setTickets(t.data)
      setRoles(r.data)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    async function run() {
      if (cancelled) return
      await load()
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [id])

  async function patchUser(body: { role?: string; suspend?: boolean }) {
    setBusy(true)
    setActionError(null)
    try {
      const res = await api.patch<{ data: UserWithCounts }>(`/api/users/${id}`, body)
      setUser(res.data)
      if (body.role !== undefined) toast(`Rol actualizado: ${roles.find((role) => role.key === res.data.role_key)?.name ?? res.data.role_key}.`, 'success')
      else if (body.suspend !== undefined) toast(res.data.suspended_at ? 'Cuenta suspendida.' : 'Cuenta reactivada.', 'success')
    } catch (err) {
      setActionError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  async function changeRole(next: string) {
    if (!canAssignRole || !user || next === user.role_key) return
    const label = roles.find((r) => r.key === next)?.name ?? next
    if (!(await confirmAction({ title: '¿Cambiar el rol?', description: `Cambiar el rol de ${user.display_name ?? user.email} a «${label}».`, confirmLabel: 'Cambiar rol' }))) return
    void patchUser({ role: next })
  }

  async function toggleSuspend() {
    if (!canSuspend || !user) return
    const willSuspend = user.suspended_at === null
    if (!(await confirmAction({
      title: willSuspend ? '¿Suspender la cuenta?' : '¿Reactivar la cuenta?',
      description: willSuspend ? `${user.display_name ?? user.email} no podrá iniciar sesión.` : `${user.display_name ?? user.email} podrá iniciar sesión de nuevo.`,
      confirmLabel: willSuspend ? 'Suspender' : 'Reactivar',
      destructive: willSuspend,
    }))) return
    void patchUser({ suspend: willSuspend })
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault()
    setCpError(null)
    if (!canChangePassword || !user) return
    const problem = passwordPolicyMessage(cpPassword)
    if (problem) {
      setCpError(problem)
      return
    }
    setCpBusy(true)
    try {
      await api.patch(`/api/users/${id}`, { password: cpPassword })
      setCpOpen(false)
      setCpPassword('')
      toast('Contraseña actualizada.', 'success')
    } catch (err) {
      setCpError((err as ApiError).message)
    } finally {
      setCpBusy(false)
    }
  }

  if (loading) {
    return <div className="card p-6 text-sm text-slate-500">Cargando…</div>
  }

  if (error) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
        {error}
      </div>
    )
  }

  if (!user) return null

  const initial = (user.display_name ?? user.email ?? '?').charAt(0).toUpperCase()
  const suspended = user.suspended_at !== null
  const canAssignSupervisor = !isSelf && profile?.role_key === 'admin' && canAssignRole && canWith(profile, 'admin.viewAccounts') && user.role_key === 'soporte'
  const showAdminPanel = !isSelf && (canAssignRole || canSuspend || canChangePassword || canAssignSupervisor)
  const roleName = roles.find((role) => role.key === user.role_key)?.name ?? user.role_key

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Link to="/users" className="btn-ghost p-2" aria-label="Volver">
          <ArrowLeft size={16} />
        </Link>
        <h1 className="text-2xl font-semibold text-slate-900">
          {user.display_name ?? user.email}
        </h1>
        {suspended && (
          <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
            Suspendido
          </span>
        )}
      </div>

      <div className="card flex flex-wrap items-center gap-4 p-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-slate-200 text-base font-medium text-slate-700">
          {initial}
        </div>
        <div className="min-w-0 flex-1">
          <div className="break-words text-sm font-medium text-slate-900">
            {user.display_name ?? 'Sin nombre'}
          </div>
          <div className="break-all text-xs text-slate-500">{user.email}</div>
          <div className="mt-1 text-xs text-slate-400">
            Rol: <span className="break-words font-medium">{roleName}</span>
          </div>
        </div>
        <div className="grid w-full grid-cols-3 gap-4 text-center text-xs sm:w-auto">
          <div>
            <div className="text-base font-semibold text-slate-900">
              {user.open_count}
            </div>
            <div className="text-slate-500">Abiertos</div>
          </div>
          <div>
            <div className="text-base font-semibold text-slate-900">
              {user.closed_count}
            </div>
            <div className="text-slate-500">Cerrados</div>
          </div>
          <div>
            <div className="text-base font-semibold text-slate-900">
              {user.total_count}
            </div>
            <div className="text-slate-500">Total</div>
          </div>
        </div>
      </div>

      {showAdminPanel && (
        <section className="card space-y-3 p-4">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Administración
          </h2>
          {actionError && (
            <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {actionError}
            </p>
          )}
          {canAssignRole && (
            <RolePicker
              roles={roles}
              currentKey={user.role_key}
              currentName={roleName}
              disabled={busy || cpBusy}
              onSelect={changeRole}
            />
          )}
          {canAssignSupervisor && <SupervisorAssignment key={user.id} userId={user.id} suspended={suspended} disabled={busy || cpBusy} />}
          <div className="flex flex-wrap items-center gap-3">
            {canSuspend && (
              <button
                type="button"
                onClick={toggleSuspend}
                disabled={busy}
                className="btn-ghost text-sm"
              >
                {suspended ? <Play size={14} /> : <Pause size={14} />}
                {suspended ? 'Reactivar' : 'Suspender'}
              </button>
            )}
            {canChangePassword && <button
              type="button"
              onClick={() => { setCpPassword(''); setCpError(null); setCpOpen(true) }}
              disabled={busy || cpBusy}
              className="btn-ghost text-sm"
            >
              Cambiar contraseña
            </button>}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-2 text-sm font-semibold text-slate-700">
          Tickets asignados ({tickets.length})
        </h2>
        {tickets.length === 0 ? (
          <div className="card p-6 text-sm text-slate-500">
            Aún no tiene tickets asignados.
          </div>
        ) : (
          <ul className="card divide-y divide-slate-100">
            {tickets.map((t) => (
              <li key={t.id} className="px-4 py-3">
                <Link
                  to={`/incidencias/${t.id}`}
                  className="flex items-center justify-between gap-3 hover:text-[#062a63]"
                >
                  <span className="truncate font-medium text-slate-900">
                    {t.name}
                  </span>
                  <StatusBadge status={t.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <dialog
        ref={dialogRef}
        onCancel={() => setCpOpen(false)}
        className="apollo-existing-dialog fixed inset-0 z-50 open:flex items-center justify-center"
      >
        <div className="apollo-modal-panel bg-white rounded-2xl p-6 shadow-xl w-full max-w-sm border border-slate-200">
          <h3 className="mb-1 text-lg font-semibold text-slate-900">
            Cambiar contraseña
          </h3>
          <p className="mb-4 text-sm text-slate-500">
            La nueva contraseña se aplica de inmediato. El usuario deberá usarla en su próximo inicio de sesión.
          </p>
          {cpError && (
            <p role="alert" className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {cpError}
            </p>
          )}
          <form onSubmit={handleChangePassword} className="space-y-3">
            <label htmlFor="cp-password" className="text-xs font-medium text-slate-600 block">
              Nueva contraseña
            </label>
            <input
              id="cp-password"
              type="password"
              value={cpPassword}
              onChange={(e) => setCpPassword(e.target.value)}
              autoComplete="new-password"
              className="input"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCpOpen(false)}
                disabled={cpBusy}
                className="btn-ghost text-sm disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={cpBusy}
                className="btn-primary text-sm disabled:opacity-50"
              >
                {cpBusy ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </form>
        </div>
      </dialog>
    </div>
  )
}

type SupervisorAssignmentResponse = { data: { supervisor_id: string | null } }
type AssignableUser = { id: string; role_key: string; display_name: string | null }

function SupervisorAssignment({ userId, suspended, disabled }: { userId: string; suspended: boolean; disabled: boolean }) {
  const fieldId = useId()
  const toast = useToast()
  const [supervisors, setSupervisors] = useState<AssignableUser[]>([])
  const [loaded, setLoaded] = useState(false)
  const [current, setCurrent] = useState('')
  const [selected, setSelected] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const path = `/api/users/${userId}/supervisor`
  useEffect(() => {
    let active = true
    Promise.all([
      api.get<SupervisorAssignmentResponse>(path),
      api.get<{ data: AssignableUser[] }>('/api/users/assignable'),
    ]).then(([assignment, roster]) => {
      if (!active) return
      const supervisorId = assignment.data.supervisor_id ?? ''
      setSupervisors(roster.data.filter((agent) => agent.role_key === 'supervisor'))
      setCurrent(supervisorId)
      setSelected(supervisorId)
      setLoaded(true)
    }).catch((err: unknown) => {
      if (active) setError(err instanceof ApiError ? err.message : 'No se pudo cargar el supervisor.')
    })
    return () => { active = false }
  }, [path])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!loaded || disabled || saving || selected === current || (suspended && selected)) return
    setError(null)
    setSaving(true)
    try {
      const result = await api.patch<SupervisorAssignmentResponse>(path, { supervisor_id: selected || null })
      const supervisorId = result.data.supervisor_id ?? ''
      setCurrent(supervisorId)
      setSelected(supervisorId)
      toast(supervisorId ? 'Supervisor actualizado.' : 'Supervisor retirado.', 'success')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar el supervisor.')
    } finally {
      setSaving(false)
    }
  }

  const unavailable = current && !supervisors.some((supervisor) => supervisor.id === current)

  return (
    <form onSubmit={save} className="max-w-sm space-y-2">
      <label htmlFor={fieldId} className="block text-sm font-medium text-slate-700">Supervisor</label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <select
          id={fieldId}
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
          disabled={!loaded || disabled || saving}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-base text-slate-900 sm:text-sm"
        >
          {!loaded ? (
            <option value="">{error ? 'No disponible' : 'Cargando…'}</option>
          ) : (
            <>
              <option value="">Sin supervisor</option>
              {unavailable && <option value={current} disabled>Supervisor actual no disponible</option>}
              {supervisors.map((supervisor) => (
                <option key={supervisor.id} value={supervisor.id} disabled={suspended}>{supervisor.display_name ?? 'Supervisor sin nombre'}</option>
              ))}
            </>
          )}
        </select>
        <button type="submit" className="btn-primary" disabled={!loaded || disabled || saving || selected === current || Boolean(suspended && selected)}>
          {saving ? 'Guardando…' : 'Guardar supervisor'}
        </button>
      </div>
    </form>
  )
}

/**
 * Use controls rendered in the page rather than the mobile OS select menu.
 * The disclosure supports ordinary button keyboard behavior and does not
 * move focus while opening; Escape and selecting return focus to the trigger.
 */
function RolePicker({ roles, currentKey, currentName, disabled, onSelect }: {
  roles: RoleOption[]
  currentKey: string
  currentName: string
  disabled: boolean
  onSelect: (key: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const trigger = useRef<HTMLButtonElement>(null)

  function close() {
    setExpanded(false)
    trigger.current?.focus()
  }

  return (
    <div
      className="w-full max-w-sm"
      onKeyDown={(event) => {
        if (expanded && event.key === 'Escape') {
          event.preventDefault()
          close()
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-expanded={expanded}
        aria-controls={panelId}
        disabled={disabled || roles.length === 0}
        onClick={() => setExpanded((open) => !open)}
        className="btn-ghost w-full min-w-0 justify-between border border-slate-200 bg-white px-3 py-2 text-left text-slate-900"
      >
        <span className="min-w-0">
          <span className="block text-xs text-slate-600">Cambiar rol</span>
          <span className="block break-words text-sm font-semibold">{currentName}</span>
        </span>
        <ChevronDown size={16} aria-hidden="true" className={clsx('shrink-0', expanded && 'rotate-180')} />
      </button>
      <ul
        id={panelId}
        aria-label="Roles disponibles"
        hidden={!expanded}
        className="apollo-menu mt-1 space-y-1 p-1"
      >
        {roles.map((role) => {
          const selected = role.key === currentKey
          return (
            <li key={role.key}>
              <button
                type="button"
                disabled={disabled}
                aria-current={selected ? true : undefined}
                onClick={() => {
                  close()
                  if (!selected) onSelect(role.key)
                }}
                className={clsx(
                  'flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm text-slate-900 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600',
                  selected && 'bg-slate-100 font-semibold',
                )}
              >
                <span className="min-w-0 break-words">{role.name}</span>
                {selected && <Check size={16} aria-hidden="true" className="shrink-0" />}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function StatusBadge({ status }: { status: Ticket['status'] }) {
  const styles = {
    open: 'bg-sky-100 text-sky-700',
    in_progress: 'bg-amber-100 text-amber-700',
    closed: 'bg-slate-100 text-slate-600',
  } as const
  const labels = { open: 'Abierto', in_progress: 'En progreso', closed: 'Cerrado' } as const
  return (
    <span
      className={clsx(
        'rounded-full px-2 py-0.5 text-xs font-medium',
        styles[status],
      )}
    >
      {labels[status]}
    </span>
  )
}
