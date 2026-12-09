import { cookies as responseCookies, headers } from 'next/headers'
import {
  cookieName, sessionRenewalIntervalSeconds, sessionSeconds, sessionToken, trustedOrigin, webOrigin,
} from '@/services/private-auth/policy'
import { currentIdentity, renewSession } from '@/services/private-auth/repository'
import { tokenDigest } from '@/services/private-auth/crypto'
import { NextResponse } from 'next/server'
import { createSupabaseAdminClient } from './supabase/admin'
import { needsOrigin, originRejected, probeOrigin } from './origin-guard'
import type { Permission } from './permissions'

export interface AuthedUser {
  id: string
  email: string | null
  role: 'admin' | 'supervisor' | 'soporte'
  role_key: string
  permissions: Permission[]
  display_name: string | null
  /** Self-set contact number from the profile page. Display only. */
  phone: string | null
  suspended_at: string | null
  deleted_at: string | null
}

/**
 * Returns the current authenticated user from the opaque CRM session cookie.
 * The identity lives in crm_identity.users; the profile and its permission
 * keyring still live in `public`. Suspended or deleted profiles are rejected.
 */
export async function getCurrentUser(request?: Request): Promise<AuthedUser | null> {
  const h = request?.headers ?? await headers()
  const cookies = h.get('cookie') ?? ''
  // Sin una cookie de sesión no hay nada que validar, y el origen (que solo
  // importa para nombrar la cookie y para exigir el Origin en las
  // mutaciones) no se resuelve: una petición anónima no puede fallar por
  // falta de configuración.
  if (!cookies.includes(cookieName(true)) && !cookies.includes(cookieName(false))) return null

  const origin = webOrigin()
  if (request && !['GET','HEAD','OPTIONS'].includes(request.method) && !trustedOrigin(request, origin)) return null
  const secure = origin.startsWith('https:')
  const token = sessionToken(cookies, secure)
  if (!token) return null
  const digest = tokenDigest(token)
  const identity = await currentIdentity(digest)
  if (!identity) return null
  const userId: string = identity.id
  const userEmail: string | null = identity.email

  // El cliente de Supabase se crea AQUÍ, y no antes, por dos razones.
  //
  // La primera es el orden: una petición anónima no necesita un cliente de
  // base de datos, y crearlo exige credenciales. Si el cliente se creara al
  // principio, una petición sin sesión con el entorno incompleto sería un
  // `throw` en vez de un 401 honesto.
  //
  // La segunda es el build. Con `cacheComponents`, un GET Route Handler se
  // prerenderiza en el build si no toca datos de runtime; lo que lo detiene
  // es leer `request.headers`. Si el cliente se creara ANTES de leer la
  // cookie, el build —que no tiene credenciales— truena antes de llegar ahí,
  // y la ruta entera se cae con `Error occurred prerendering page`.
  const admin = createSupabaseAdminClient()

  const { data: profileRow } = await admin
    .from('profiles')
    .select('id, role, role_key, display_name, phone, suspended_at, deleted_at')
    .eq('id', userId)
    .maybeSingle<{
      id: string
      role: AuthedUser['role']
      role_key: string | null
      display_name: string | null
      phone: string | null
      suspended_at: string | null
      deleted_at: string | null
    }>()

  const profile = profileRow
  if (!profile) return null
  if (profile.suspended_at || profile.deleted_at) return null

  // One round trip resolves the whole keyring. A custom role that grants
  // nothing resolves to an empty array — which is exactly what should happen,
  // and is debuggable instead of silently acting as admin.
  const { data: permKeys } = await admin.rpc('resolve_permissions', {
    p_profile_id: userId,
  })

  const callerOrigin = request?.headers.get('origin')
  const fetchSite = request?.headers.get('sec-fetch-site')
  if (request && !['HEAD', 'OPTIONS'].includes(request.method) &&
      (!callerOrigin || callerOrigin === origin) && (!fetchSite || fetchSite === 'same-origin')) {
    const now = Date.now()
    const remaining = identity.expires_at.getTime() - now
    const renewAfter = (sessionSeconds - sessionRenewalIntervalSeconds) * 1000
    const expires = remaining <= renewAfter ? await renewSession(digest) : identity.expires_at
    if (expires === null) return null
    // Briefly replay the same absolute expiry on retries so an interrupted
    // renewal response does not usually leave the browser with its old limit.
    const replayBoundary = (sessionSeconds - 10 * 60) * 1000
    if (expires && expires.getTime() - now > replayBoundary) {
      (await responseCookies()).set(cookieName(secure), token, {
        expires, httpOnly: true, path: '/', sameSite: 'strict', secure,
      })
    }
  }

  return {
    id: userId,
    email: userEmail,
    role: profile.role,
    role_key: profile.role_key ?? profile.role,
    permissions: Array.isArray(permKeys) ? (permKeys as Permission[]) : [],
    display_name: profile.display_name ?? null,
    phone: profile.phone ?? null,
    suspended_at: profile.suspended_at ?? null,
    deleted_at: profile.deleted_at ?? null,
  }
}

/**
 * La puerta del origen.
 *
 * Se responde 403 `origin_rejected` — y no 401 — porque la sesión puede
 * estar perfectamente: lo que falla es el ORIGEN de la escritura. Un 401
 * diría "no hay sesión" y mandaría al cliente a iniciar sesión otra vez.
 *
 * Sin `CRM_WEB_ORIGIN` no hay origen de confianza contra el cual validar:
 * la puerta se cierra con 503 y se dice por qué. Un entorno incompleto
 * falla ruidoso, nunca en silencio.
 *
 * El porqué de que el guard viva aquí (y no en un middleware) está en
 * `src/lib/origin-guard.ts`.
 */
function originRejection(request: Request): NextResponse | null {
  const probe = probeOrigin(request)
  if (!needsOrigin(probe)) return null

  let expected: string
  try {
    expected = webOrigin()
  } catch (error) {
    console.warn('[auth] CRM_WEB_ORIGIN no está configurado o no es un origen exacto', error)
    return NextResponse.json(
      {
        code: 'origin_unavailable',
        error: 'origin_unavailable',
        message: 'Origin guard is not configured',
      },
      { status: 503 },
    )
  }

  if (!originRejected(probe, expected)) return null
  return NextResponse.json(
    { code: 'origin_rejected', error: 'origin_rejected', message: 'Origin not allowed' },
    { status: 403 },
  )
}

/**
 * Returns 401 response when no user, 403 when role doesn't match.
 * Returns the user on success so callers can use it directly.
 *
 * La `request` es OBLIGATORIA: sin ella el guard no sabe el método y la
 * mutación se quedaría sin control de origen en silencio.
 */
export async function requireUser(request: Request): Promise<
  { user: AuthedUser } | { error: NextResponse }
> {
  const rejection = originRejection(request)
  if (rejection) return { error: rejection }

  const user = await getCurrentUser(request)
  if (!user) {
    return {
      error: NextResponse.json(
        { code: 'unauthorized', error: 'unauthorized', message: 'Not signed in' },
        { status: 401 },
      ),
    }
  }
  return { user }
}

export async function requireRole(
  roles: AuthedUser['role'][],
  request: Request,
): Promise<{ user: AuthedUser } | { error: NextResponse }> {
  const result = await requireUser(request)
  if ('error' in result) return result
  if (!roles.includes(result.user.role)) {
    return {
      error: NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: `Requires role: ${roles.join(' | ')}`,
        },
        { status: 403 },
      ),
    }
  }
  return result
}

/**
 * Enforces a single permission key (R2, recommendation 1).
 *
 * This is the guard new code should use. `requireRole` still exists because
 * it is what 48 route handlers call today, but it can only express "which of
 * the three shipped roles" — it cannot express "whoever holds the key to
 * reopen tickets", which is the whole point of custom roles.
 *
 * Passing several keys means "any of these" (OR). Use requireAllPermissions
 * when every key is needed.
 */
export async function requirePermission(
  permissions: Permission[],
  request: Request,
): Promise<{ user: AuthedUser } | { error: NextResponse }> {
  const result = await requireUser(request)
  if ('error' in result) return result

  const held = result.user.permissions
  const granted = permissions.some((p) => held.includes(p))
  if (!granted) {
    return {
      error: NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: `Requires permission: ${permissions.join(' | ')}`,
          required: permissions,
        },
        { status: 403 },
      ),
    }
  }
  return result
}

/** Every listed key must be held. */
export async function requireAllPermissions(
  permissions: Permission[],
  request: Request,
): Promise<{ user: AuthedUser } | { error: NextResponse }> {
  const result = await requireUser(request)
  if ('error' in result) return result

  const held = result.user.permissions
  const missing = permissions.filter((p) => !held.includes(p))
  if (missing.length > 0) {
    return {
      error: NextResponse.json(
        {
          code: 'forbidden',
          error: 'forbidden',
          message: `Missing permissions: ${missing.join(', ')}`,
          required: permissions,
        },
        { status: 403 },
      ),
    }
  }
  return result
}
