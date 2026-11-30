/**
 * Sesión privada del CRM para los scripts y la suite de integración.
 *
 * El CRM ya no usa Supabase Auth: la sesión es una cookie opaca que emite
 * `POST /api/identity/login`. Estos helpers inician sesión contra la API
 * viva y devuelven el valor de la cookie para mandarlo en cada petición.
 *
 * La contraseña se pasa como argumento de una función (nunca en la URL, ni en
 * la salida, ni en un archivo).
 */

import { createHash } from 'node:crypto'

/** La API solo acepta escrituras desde el origen exacto del SPA. */
export function webOrigin(): string {
  return process.env.CRM_WEB_ORIGIN ?? 'http://localhost:5173'
}

export function apiUrl(): string {
  return process.env.E2E_API_URL ?? 'http://localhost:3000'
}

/** Inicia sesión y devuelve el valor de la cookie de sesión. */
export async function loginSession(
  email: string,
  password: string,
): Promise<string> {
  const res = await fetch(`${apiUrl()}/api/identity/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin: webOrigin() },
    body: JSON.stringify({ email, password }),
  })
  if (res.status !== 204) {
    throw new Error(`login(${email}): HTTP ${res.status}`)
  }
  const cookie = res.headers.get('set-cookie')?.split(';')[0]
  if (!cookie) throw new Error(`login(${email}): la API no devolvió cookie`)
  return cookie
}

/** Cabecera `Cookie:` lista para cada petición. */
export function cookieHeader(cookie: string): string {
  return cookie
}

/**
 * El digest con el que la API guarda la sesión: SHA-256 del valor crudo de la
 * cookie. Es lo que espera `crm_identity.create_account` para autorizar un alta.
 */
export function sessionDigest(cookie: string): string {
  return createHash('sha256').update(cookie.split(';')[0]!.split('=')[1]!).digest('hex')
}
