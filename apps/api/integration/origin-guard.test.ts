import { describe, it, expect, beforeAll } from 'vitest'
import 'dotenv/config'
import { loginSession } from '../scripts/lib/session'

/**
 * El guard de origen, contra una API viva.
 *
 * La sesión del CRM es una cookie propia. Si una mutación llegara desde otro
 * sitio, el navegador mandaría la cookie y la escritura ocurriría con la
 * sesión de quien la pidió: por eso toda mutación exige el origen EXACTO de
 * la SPA.
 *
 * Este control vivía en un middleware que emitía una Edge Function: dentro
 * de un servicio de Vercel eso se rechaza al desplegar. Ahora vive en la capa
 * de auth, y esta suite comprueba contra la API real que sigue haciendo lo
 * mismo: 403 `origin_rejected` y NADA escrito.
 *
 * Fuera de una instancia efímera la suite se omite entera (y queda dicho),
 * nunca pasa en verde sin haber ejecutado nada.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3000'
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL
const AGENT_EMAIL = process.env.E2E_AGENT_EMAIL
const PASSWORD = process.env.E2E_PASSWORD

const enabled = Boolean(ADMIN_EMAIL && AGENT_EMAIL && PASSWORD)

if (!enabled) {
  console.warn(
    '[origin] Suite omitida: no hay credenciales sintéticas (E2E_ADMIN_EMAIL, ' +
      'E2E_AGENT_EMAIL, E2E_PASSWORD).',
  )
}

/** El origen de la SPA: el que la API acepta. */
const ownOrigin = process.env.CRM_WEB_ORIGIN ?? 'http://localhost:5173'

async function api(
  token: string,
  path: string,
  init: { method?: string; body?: unknown; origin?: string | null } = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    Cookie: token,
    'Content-Type': 'application/json',
  }
  // `origin: null` significa "no mandes Origin" (una mutación sin origen).
  if (init.origin !== null) headers['Origin'] = init.origin ?? ownOrigin

  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await res.text()
  let body: any = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: res.status, body }
}

describe.skipIf(!enabled)('el guard de origen — la puerta de las mutaciones', () => {
  let agentToken = ''
  let originalName = ''

  beforeAll(async () => {
    agentToken = await loginSession(AGENT_EMAIL!, PASSWORD!)
    const me = await api(agentToken, '/api/me')
    originalName = me.body?.data?.display_name ?? ''
  })

  it('una mutación con un Origin ajeno responde 403 origin_rejected', async () => {
    const res = await api(agentToken, '/api/me', {
      method: 'PATCH',
      body: { display_name: 'No deberia escribirse' },
      origin: 'https://atacante.example.test',
    })

    expect(res.status).toBe(403)
    expect(res.body?.code).toBe('origin_rejected')
  })

  it('esa mutación NO se escribe: el nombre sigue siendo el de antes', async () => {
    const me = await api(agentToken, '/api/me')
    expect(me.body?.data?.display_name).toBe(originalName)
  })

  it('una mutación sin Origin también se rechaza', async () => {
    const res = await api(agentToken, '/api/me', {
      method: 'PATCH',
      body: { display_name: 'No deberia escribirse' },
      origin: null,
    })

    expect(res.status).toBe(403)
    expect(res.body?.code).toBe('origin_rejected')
  })

  it('una lectura con un Origin ajeno NO se rechaza (GET no depende del origen)', async () => {
    const res = await api(agentToken, '/api/me', { origin: 'https://atacante.example.test' })

    expect(res.status).toBe(200)
  })

  it('una mutación con el origen de la SPA sí se acepta', async () => {
    const nombre = 'Nombre Sintético Origen'
    try {
      const res = await api(agentToken, '/api/me', {
        method: 'PATCH',
        body: { display_name: nombre },
      })

      expect(res.status).toBe(200)

      const me = await api(agentToken, '/api/me')
      expect(me.body?.data?.display_name).toBe(nombre)
    } finally {
      // El nombre vuelve SIEMPRE: un fallo a mitad no deja el perfil sucio
      // (el stack local es persistente y el caso se repite).
      const restore = await api(agentToken, '/api/me', {
        method: 'PATCH',
        body: { display_name: originalName },
      })
      expect(restore.status).toBe(200)
    }
  })

  it('el nombre vuelve al que tenía (limpieza del caso)', async () => {
    const me = await api(agentToken, '/api/me')
    expect(me.body?.data?.display_name).toBe(originalName)
  })
})
