import { useEffect, useState } from 'react'
import { LogOut, User } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import PushSettings from '@/components/profile/PushSettings'

/**
 * Profile — the account holder's own name and phone.
 *
 * Scope is two fields on purpose. Role, suspension and account existence are
 * admin decisions; this page is where someone fills in what only they know.
 * The allowlist lives on the server (PATCH /api/me), not here, so widening this
 * form would not grant anything on its own.
 *
 * Email is shown read-only: it is the login identity, and changing it is an
 * auth-level operation, not a profile edit.
 */
export default function ProfilePage() {
  const profile = useAuthStore((s) => s.profile)
  const user = useAuthStore((s) => s.user)
  const refreshProfile = useAuthStore((s) => s.refreshProfile)
  const signOut = useAuthStore((s) => s.signOut)
  const navigate = useNavigate()
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState(false)

  const [displayName, setDisplayName] = useState('')
  const [phone, setPhone] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  // Whether the person already touched the form. `dirty` is what keeps the
  // arrival of /api/me from wiping what they typed.
  const [dirty, setDirty] = useState(false)

  // Seed from the resolved profile once it arrives; /api/me is async, so the
  // first render legitimately has nothing to show.
  //
  // The seeding is skipped when the form is already dirty. Without that
  // guard, typing while your profile was still loading got overwritten the
  // moment /api/me answered: the field went back to the old name and the
  // save persisted the previous value while the UI said "Perfil guardado".
  useEffect(() => {
    if (!profile || dirty) return
    setDisplayName(profile.display_name ?? '')
    setPhone(profile.phone ?? '')
  }, [profile, dirty])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      await api.patch('/api/me', {
        display_name: displayName.trim(),
        phone: phone.trim() || null,
      })
      // Re-read /api/me so the Topbar and every permission-gated control see
      // the new name without a reload.
      await refreshProfile()
      setSaved(true)
      setDirty(false)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  async function logout() {
    if (loggingOut) return
    setLoggingOut(true)
    setLogoutError(false)
    try {
      await signOut()
      navigate('/login', { replace: true, state: { redirect: '/' } })
    } catch {
      setLogoutError(true)
    } finally {
      setLoggingOut(false)
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-8 pb-6">
      <header className="space-y-4 pt-2">
        <h1 className="px-1 text-3xl font-bold tracking-tight text-slate-900">Mi perfil</h1>
        <div className="ios-settings-group flex items-center gap-4 px-5 py-5">
        <div className="grid size-16 shrink-0 place-items-center rounded-full bg-[#062a63]/10 text-[#062a63]">
          {profile?.display_name?.trim() ? <span className="text-2xl font-semibold">{profile.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join('')}</span> : <User size={32} aria-hidden="true" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="break-words text-lg font-semibold text-slate-900">{profile?.display_name || user?.email}</p>
          <p className="mt-1 text-sm text-slate-500 capitalize">{profile?.role_key === 'admin' ? 'Administrador' : profile?.role_key}</p>
        </div>
        </div>
      </header>

      {profile?.id && <PushSettings key={profile.id} userId={profile.id} />}
      <section aria-labelledby="profile-data-title" className="space-y-3">
        <h2 id="profile-data-title" className="ios-settings-title">Datos personales</h2>
      <form onSubmit={save} className="space-y-3">
        <div className="ios-settings-group divide-y divide-slate-100">
        <div className="px-5 py-4">
          <label className="block text-sm font-medium text-slate-700" htmlFor="profile-email">
            Correo electrónico
          </label>
          {/* Read-only on purpose: the email is the login identity. Changing it
              is an auth operation, not a profile field. */}
          <input
            id="profile-email"
            type="email"
            className="input mt-1 bg-slate-50 text-slate-500"
            value={profile?.id ? (user?.email ?? '') : ''}
            readOnly
            disabled
          />
        </div>

        <div className="px-5 py-4">
          <label className="block text-sm font-medium text-slate-700" htmlFor="profile-name">
            Nombre
          </label>
          <input
            id="profile-name"
            type="text"
            maxLength={120}
            placeholder="Cómo te llamamos"
            className="input mt-1"
            value={displayName}
            onChange={(e) => {
              setDirty(true)
              setDisplayName(e.target.value)
            }}
          />
          <p className="mt-1 text-xs text-slate-500">
            Así te verán los demás cuando te asignen una atención.
          </p>
        </div>

        <div className="px-5 py-4">
          <label className="block text-sm font-medium text-slate-700" htmlFor="profile-phone">
            Teléfono
          </label>
          <input
            id="profile-phone"
            type="tel"
            maxLength={40}
            placeholder="+52 555 123 4567"
            className="input mt-1"
            value={phone}
            onChange={(e) => {
              setDirty(true)
              setPhone(e.target.value)
            }}
          />
          <p className="mt-1 text-xs text-slate-500">
            Opcional. Facilita que tu equipo pueda contactarte.
          </p>
        </div>

        </div>
        <p className="ios-settings-description">Tu correo identifica tu cuenta y no se puede editar aquí.</p>
        {error && (
          <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}
        {saved && !error && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
            Perfil guardado.
          </div>
        )}

        <button type="submit" disabled={saving || !dirty} className="btn-primary w-full min-h-12">
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </form>
      </section>
      <section aria-labelledby="profile-session-title" className="space-y-3">
        <h2 id="profile-session-title" className="ios-settings-title">Cuenta</h2>
        <div className="ios-settings-group">
          <button type="button" disabled={loggingOut} onClick={() => void logout()} className="ios-settings-row w-full justify-center gap-2 font-semibold text-red-700 hover:bg-red-50">
            <LogOut size={18} aria-hidden="true" /> {loggingOut ? 'Cerrando sesión…' : 'Cerrar sesión'}
          </button>
        </div>
        {logoutError && <p role="alert" className="ios-settings-description text-red-700">No se pudo cerrar la sesión. Intenta de nuevo.</p>}
      </section>
    </div>
  )
}