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

const { getCurrentUser } = await import('./auth')

const TOKEN = 'a'.repeat(43)

/** El cliente que devuelve el mock de Supabase: responde a todo. */
function adminStub() {
  const builder: Record<string, unknown> = {}
  builder.select = () => builder
  builder.eq = () => builder
  builder.maybeSingle = async () => ({ data: null, error: null })
  builder.then = (onFulfilled: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null }).then(onFulfilled)
  return { from: () => builder }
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
