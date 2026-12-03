import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * El guard de sesión.
 *
 * El punto que estas pruebas fijan es un ORDEN: el cliente de Supabase se
 * crea SOLO cuando hay una sesión que resolver. Crearlo antes convertía cada
 * petición anónima en un posible `throw` — y, en el build, en un prerender
 * roto: sin credenciales en el entorno, el cliente truena antes de que el
 * handler llegue a leer la cookie, que es lo que le dice a Next.js que la
 * ruta es dinámica.
 */

const mockCreateAdmin = vi.hoisted(() => vi.fn())
const mockCurrentIdentity = vi.hoisted(() => vi.fn())

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: mockCreateAdmin,
}))

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
}))

vi.mock('@/services/private-auth/repository', () => ({
  currentIdentity: mockCurrentIdentity,
}))

vi.mock('@/services/private-auth/crypto', () => ({
  tokenDigest: vi.fn(() => 'digest'),
}))

const { getCurrentUser, requireUser, requirePermission, requireRole, requireAllPermissions } =
  await import('./auth')

const TOKEN = 'a'.repeat(43)

/** El cliente que devuelve el mock de Supabase: responde a todo. */
function adminStub() {
  const profile = {
    id: 'user-1',
    role: 'admin',
    role_key: 'admin',
    display_name: null,
    phone: null,
    suspended_at: null,
    deleted_at: null,
  }
  const builder: Record<string, unknown> = {}
  builder.select = () => builder
  builder.eq = () => builder
  builder.maybeSingle = async () => ({ data: profile, error: null })
  builder.then = (onFulfilled: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null }).then(onFulfilled)
  return {
    from: () => builder,
    rpc: async () => ({ data: [], error: null }),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRM_WEB_ORIGIN = 'http://localhost:3000'
  mockCreateAdmin.mockImplementation(() => {
    throw new Error('Supabase admin client requires SUPABASE_URL and SUPABASE_SECRET_KEY')
  })
  mockCurrentIdentity.mockResolvedValue(null)
})

describe('getCurrentUser — una petición sin sesión', () => {
  it('no crea el cliente de Supabase y no truena', async () => {
    const user = await getCurrentUser(new Request('http://localhost:3000/api/me'))

    expect(user).toBeNull()
    expect(mockCreateAdmin).not.toHaveBeenCalled()
  })

  it('tampoco con una cookie que no es de sesión', async () => {
    const request = new Request('http://localhost:3000/api/me', {
      headers: { cookie: 'otra_cosa=1' },
    })

    await expect(getCurrentUser(request)).resolves.toBeNull()
    expect(mockCreateAdmin).not.toHaveBeenCalled()
  })

  it('ni con una cookie de sesión que no existe en la base', async () => {
    const request = new Request('http://localhost:3000/api/me', {
      headers: { cookie: `crm-dev-session=${TOKEN}` },
    })

    await expect(getCurrentUser(request)).resolves.toBeNull()
    expect(mockCreateAdmin).not.toHaveBeenCalled()
  })
})

describe('getCurrentUser — una petición con sesión', () => {
  it('resuelve el cliente de Supabase para leer el perfil', async () => {
    mockCurrentIdentity.mockResolvedValue({ id: 'user-1', email: 'alguien@ejemplo.test' })
    mockCreateAdmin.mockImplementation(() => adminStub())

    const request = new Request('http://localhost:3000/api/me', {
      headers: { cookie: `crm-dev-session=${TOKEN}` },
    })

    await getCurrentUser(request)
    expect(mockCreateAdmin).toHaveBeenCalledTimes(1)
  })
})

/**
 * El guard de origen vive AQUÍ, en la capa de auth, y no en un middleware.
 *
 * Antes vivía en `apps/api/src/middleware.ts`, que emitía una Edge Function:
 * dentro de un servicio de Vercel eso se rechaza en el deploy, y renombrarlo
 * a `proxy.ts` tampoco sirve (dentro de un service el proxy nunca se ejecuta).
 *
 * Lo que NO puede cambiar es la respuesta: una mutación desde otro origen se
 * rechaza con 403 `origin_rejected` — no con 401, que diría "no hay sesión"
 * cuando lo que hay es "no vienes de donde debes".
 */
describe('el guard de origen — una mutación de otro sitio', () => {
  const foreign = { cookie: `crm-dev-session=${TOKEN}`, origin: 'https://otro.example.test' }

  it('requireUser responde 403 origin_rejected', async () => {
    const request = new Request('http://localhost:3000/api/me', {
      method: 'PATCH',
      headers: foreign,
    })

    const result = await requireUser(request)

    expect('error' in result).toBe(true)
    if (!('error' in result)) return
    expect(result.error.status).toBe(403)
    expect(await result.error.json()).toMatchObject({ code: 'origin_rejected' })
  })

  it('requirePermission, requireRole y requireAllPermissions heredan el guard', async () => {
    const request = new Request('http://localhost:3000/api/tickets', {
      method: 'POST',
      headers: foreign,
    })

    for (const result of [
      await requirePermission(['ticket.create'], request),
      await requireRole(['admin'], request),
      await requireAllPermissions(['ticket.create'], request),
    ]) {
      expect('error' in result).toBe(true)
      if (!('error' in result)) continue
      expect(result.error.status).toBe(403)
      expect(await result.error.json()).toMatchObject({ code: 'origin_rejected' })
    }
  })

  it('no se busca la sesión: el rechazo ocurre antes', async () => {
    const request = new Request('http://localhost:3000/api/me', {
      method: 'PATCH',
      headers: foreign,
    })

    await requireUser(request)

    expect(mockCurrentIdentity).not.toHaveBeenCalled()
    expect(mockCreateAdmin).not.toHaveBeenCalled()
  })

  it('una mutación sin Origin también se rechaza', async () => {
    const request = new Request('http://localhost:3000/api/me', {
      method: 'PATCH',
      headers: { cookie: `crm-dev-session=${TOKEN}` },
    })

    const result = await requireUser(request)

    expect('error' in result).toBe(true)
    if (!('error' in result)) return
    expect(result.error.status).toBe(403)
    expect(await result.error.json()).toMatchObject({ code: 'origin_rejected' })
  })
})

describe('el guard de origen — una lectura no depende del Origin', () => {
  it('un GET con un Origin ajeno no se rechaza por el origen', async () => {
    mockCurrentIdentity.mockResolvedValue({ id: 'user-1', email: 'alguien@ejemplo.test' })
    mockCreateAdmin.mockImplementation(() => adminStub())

    const request = new Request('http://localhost:3000/api/me', {
      headers: { cookie: `crm-dev-session=${TOKEN}`, origin: 'https://otro.example.test' },
    })

    const result = await requireUser(request)

    expect('error' in result).toBe(false)
  })
})
