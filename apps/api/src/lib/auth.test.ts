import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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
const mockRenewSession = vi.hoisted(() => vi.fn())
const mockSetCookie = vi.hoisted(() => vi.fn())

vi.mock('@/lib/supabase/admin', () => ({
  createSupabaseAdminClient: mockCreateAdmin,
}))

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ set: mockSetCookie })),
}))

vi.mock('@/services/private-auth/repository', () => ({
  currentIdentity: mockCurrentIdentity,
  renewSession: mockRenewSession,
}))

vi.mock('@/services/private-auth/crypto', () => ({
  tokenDigest: vi.fn(() => 'digest'),
}))

const { getCurrentUser, requireUser, requirePermission, requireRole, requireAllPermissions } =
  await import('./auth')
const { sessionSeconds } = await import('@/services/private-auth/policy')

const TOKEN = 'a'.repeat(43)

/** El origen de confianza de las pruebas: uno solo, y el mismo en todo lado. */
const TEST_ORIGIN = 'http://localhost:3000'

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
  process.env.CRM_WEB_ORIGIN = TEST_ORIGIN
  mockCreateAdmin.mockImplementation(() => {
    throw new Error('Supabase admin client requires SUPABASE_URL and SUPABASE_SECRET_KEY')
  })
  mockCurrentIdentity.mockResolvedValue(null)
  mockRenewSession.mockResolvedValue(null)
})

/**
 * El origen de confianza se lee del entorno, así que un test que lo cambia
 * lo deja cambiado: aquí se restaura SIEMPRE, para que el orden de los casos
 * no importe y ningún test posterior herede un entorno que no es el suyo.
 */
afterEach(() => {
  process.env.CRM_WEB_ORIGIN = TEST_ORIGIN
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
  const request = new Request(TEST_ORIGIN + '/api/me', {
    headers: { cookie: `crm-dev-session=${TOKEN}` },
  })

  it('resuelve el cliente de Supabase para leer el perfil', async () => {
    mockCurrentIdentity.mockResolvedValue({
      id: 'user-1', email: 'alguien@ejemplo.test', expires_at: new Date(Date.now() + sessionSeconds * 1000),
    })
    mockCreateAdmin.mockImplementation(() => adminStub())

    await getCurrentUser(request)
    expect(mockCreateAdmin).toHaveBeenCalledTimes(1)
    expect(mockRenewSession).not.toHaveBeenCalled()
  })

  it('desliza el vencimiento del servidor y de la cookie sin crear una sesión nueva', async () => {
    mockCurrentIdentity.mockResolvedValue({
      id: 'user-1', email: 'alguien@ejemplo.test', expires_at: new Date(Date.now() + 8 * 60 * 60 * 1000),
    })
    mockCreateAdmin.mockImplementation(() => adminStub())
    const expires = new Date(Date.now() + sessionSeconds * 1000)
    mockRenewSession.mockResolvedValue(expires)

    expect(await getCurrentUser(request)).toMatchObject({ id: 'user-1' })
    expect(mockRenewSession).toHaveBeenCalledWith('digest')
    expect(mockSetCookie).toHaveBeenCalledWith('crm-dev-session', TOKEN, {
      expires, httpOnly: true, path: '/', sameSite: 'strict', secure: false,
    })
  })

  it('no vuelve a emitir una cookie revocada durante la renovación', async () => {
    mockCurrentIdentity.mockResolvedValue({
      id: 'user-1', email: 'alguien@ejemplo.test', expires_at: new Date(Date.now() + 1000),
    })
    mockCreateAdmin.mockImplementation(() => adminStub())
    await expect(getCurrentUser(request)).resolves.toBeNull()
    expect(mockSetCookie).not.toHaveBeenCalled()
  })

  it('deja pasar una sesión vigente antes de aplicar la migración, sin alargar la cookie', async () => {
    mockCurrentIdentity.mockResolvedValue({
      id: 'user-1', email: 'alguien@ejemplo.test', expires_at: new Date(Date.now() + 1000),
    })
    mockCreateAdmin.mockImplementation(() => adminStub())
    mockRenewSession.mockResolvedValue(undefined)
    await expect(getCurrentUser(request)).resolves.toMatchObject({ id: 'user-1' })
    expect(mockSetCookie).not.toHaveBeenCalled()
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

/**
 * Un entorno incompleto falla RUIDOSO: sin `CRM_WEB_ORIGIN` no hay origen de
 * confianza contra el cual validar una mutación, así que la puerta se cierra
 * con 503 y dice por qué. Un 403 `origin_rejected` mentiría (el origen no
 * es que sea ajeno: es que no hay ninguno configurado), y un 401 sería peor.
 */
describe('el guard de origen — el entorno incompleto', () => {
  const mutation = () =>
    new Request('http://localhost:3000/api/me', {
      method: 'PATCH',
      headers: { cookie: `crm-dev-session=${TOKEN}`, origin: 'http://localhost:3000' },
    })

  it('sin CRM_WEB_ORIGIN una mutación responde 503 origin_unavailable', async () => {
    delete process.env.CRM_WEB_ORIGIN

    const result = await requireUser(mutation())

    expect('error' in result).toBe(true)
    if (!('error' in result)) return
    expect(result.error.status).toBe(503)
    expect(await result.error.json()).toMatchObject({ code: 'origin_unavailable' })
  })

  it('con un CRM_WEB_ORIGIN que no es un origen exacto, lo mismo', async () => {
    process.env.CRM_WEB_ORIGIN = 'http://localhost:3000/ruta'

    const result = await requireUser(mutation())

    expect('error' in result).toBe(true)
    if (!('error' in result)) return
    expect(result.error.status).toBe(503)
    expect(await result.error.json()).toMatchObject({ code: 'origin_unavailable' })
  })

  it('una lectura tampoco falla en SILENCIO: sin origen de confianza, revienta', async () => {
    // Una lectura no necesita el origen para VALIDAR nada, pero sí para
    // saber qué cookie de sesión leer (la de desarrollo y la de producción
    // se llaman distinto). Sin `CRM_WEB_ORIGIN` no se puede ni leer la
    // sesión: el fallo es ruidoso (500), nunca un "no hay sesión" silencioso
    // que mandaría al usuario a iniciar sesión otra vez.
    delete process.env.CRM_WEB_ORIGIN
    mockCurrentIdentity.mockResolvedValue({ id: 'user-1', email: 'alguien@ejemplo.test' })
    mockCreateAdmin.mockImplementation(() => adminStub())

    const request = new Request('http://localhost:3000/api/me', {
      headers: { cookie: `crm-dev-session=${TOKEN}` },
    })

    await expect(requireUser(request)).rejects.toThrow('Missing CRM_WEB_ORIGIN')
  })
})
