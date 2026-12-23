import { create } from 'zustand'
import { api } from '@/lib/api'
import { disablePushOnCurrentBrowser } from '@/lib/webPush'
import type { Role, Permission } from '@/lib/permissions'

export interface Profile {
  id: string
  display_name: string | null
  /** Self-set contact number from the profile page. */
  phone: string | null
  /** Legacy role, still one of the three shipped slugs. */
  role: Role
  /** Source of truth: the slug of the role in public.roles (R2). */
  role_key: string
  /** Resolved keyring from /api/me. Authoritative for what the user may do. */
  permissions: Permission[]
  avatar_url: string | null
  suspended_at?: string | null
  deleted_at?: string | null
}

interface AuthState {
  initialized: boolean
  loading: boolean
  session: { kind: 'private' } | null
  user: { id: string; email: string } | null
  profile: Profile | null

  hydrate: () => Promise<void>
  signIn: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  refreshProfile: () => Promise<void>
}

let generation = 0
let hydrating: Promise<void> | null = null
type PrivateProfile = Profile & { email: string }
async function loadPrivate() {
  const { data } = await api.get<{ data: PrivateProfile }>('/api/me')
  return { profile: data, user: { id: data.id, email: data.email }, session: { kind: 'private' as const } }
}
export const useAuthStore = create<AuthState>((set, get) => ({
  initialized: false,
  loading: false,
  session: null,
  user: null,
  profile: null,

  hydrate() {
    if (get().initialized) return Promise.resolve()
    if (hydrating) return hydrating
    set({ loading: true })

    const pending = ++generation
    window.addEventListener('crm:session-expired', clearPrivate)
    hydrating = (async () => {
      try {
        const state = await loadPrivate()
        if (generation === pending) set(state)
      } catch {
        if (generation === pending) clearPrivate()
      } finally {
        set({ initialized: true, loading: false })
        hydrating = null
      }
    })()
    return hydrating
  },

  async signIn(email, password) {
    set({ loading: true })
    const pending = ++generation
    try {
      await api.post('/api/identity/login', { email, password })
      const state = await loadPrivate()
      if (generation === pending) set(state)
    } catch {
      throw new Error('No se pudo iniciar sesión. Revisa tus datos o intenta más tarde.')
    } finally {
      set({ loading: false })
    }
  },

  async signOut() {
    const userId = get().user?.id
    // Don't leave this account sending alerts to a shared browser after logout.
    try { await disablePushOnCurrentBrowser(userId) } catch { /* Never block logout. */ }
    await api.post('/api/identity/logout', {})
    clearPrivate()
  },

  /**
   * Loads the signed-in user's profile + resolved permission keyring.
   *
   * Reads /api/me rather than the profiles table: permissions live in
   * role_permissions, so the table alone cannot answer "what may this person
   * do". The API is the single source.
   *
   * If the call fails (offline, API down) the previous profile is kept —
   * better to render stale permissions than to log the user out mid-task.
   */
  async refreshProfile() {
    const user = get().user
    if (!user) return

    const pending = generation
    try {
      const state = await loadPrivate()
      if (generation === pending) set(state)
    } catch {
      /* 401 clears state in the API client */
    }
  },
}))

function clearPrivate() {
  generation++
  useAuthStore.setState({ session: null, user: null, profile: null })
}
