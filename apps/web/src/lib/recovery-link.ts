/**
 * El enlace de recuperación llega con los tokens en el hash de la URL, y el
 * cliente de Supabase los consume al arrancar: los cambia por una sesión y
 * BORRA el hash. Si la página leyera el hash al montarse, en una carga lenta
 * encontraría la URL ya limpia y no sabría que viene de un enlace de
 * recuperación: el operador volvería a ver el formulario del correo, sin
 * ninguna forma de escribir la contraseña nueva.
 *
 * Por eso el hash se captura ANTES de crear el cliente (`lib/supabase.ts`
 * llama a `captureRecoveryLink()` justo antes de `createClient`), y la marca
 * viaja en `sessionStorage`, que sobrevive a una recarga de la misma pestaña.
 * Es por pestaña a propósito: el enlace se abre en una pestaña nueva y una
 * sesión normal en otra pestaña no debe caer en este flujo.
 */

const PENDING_KEY = 'crm-web-recovery'

export type RecoveryLink = {
  /** El enlace del correo: hay que pedir la contraseña nueva. */
  hasTokens: boolean
  /** GoTrue devuelve un error en el hash cuando el enlace venció o ya se usó. */
  errorCode: string | null
}

let captured: RecoveryLink | null = null

function readHash(): RecoveryLink {
  const hash = typeof window === 'undefined' ? '' : window.location.hash
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  return {
    // `type=recovery` es lo que distingue este enlace de una sesión normal.
    hasTokens: params.get('type') === 'recovery',
    errorCode: params.get('error_code'),
  }
}

function remember(): void {
  try {
    window.sessionStorage.setItem(PENDING_KEY, '1')
  } catch {
    // Sin almacenamiento (modo privado, política del navegador) el flujo
    // sigue funcionando: solo se pierde si la página se recarga.
  }
}

/** Lee el hash AHORA. Tiene que correr antes de que el cliente lo consuma. */
export function captureRecoveryLink(): RecoveryLink {
  captured = readHash()
  if (captured.hasTokens) remember()
  return captured
}

/** Lo capturado al arrancar (o lo que hay en la URL si nadie capturó). */
export function getRecoveryLink(): RecoveryLink {
  return captured ?? captureRecoveryLink()
}

/** ¿Esta pestaña viene de un enlace de recuperación y aún no termina? */
export function recoveryPending(): boolean {
  try {
    return window.sessionStorage.getItem(PENDING_KEY) === '1'
  } catch {
    return false
  }
}

/** El flujo terminó (o la sesión ya no sirve): no se vuelve a pedir. */
export function clearRecoveryPending(): void {
  try {
    window.sessionStorage.removeItem(PENDING_KEY)
  } catch {
    // Nada que limpiar.
  }
}
