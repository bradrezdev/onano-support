/**
 * Cliente de Twilio y su configuración.
 *
 * El módulo no falla al importarse: la falta de credenciales se reporta
 * cuando alguien intenta usarlas. Un webhook entrante sin `TWILIO_AUTH_TOKEN`
 * se rechaza con 503 (nada escrito); un envío saliente sin credenciales se
 * rechaza con 503 (nada registrado). Nunca a medias.
 *
 * Las dos credenciales sirven para cosas distintas y no se intercambian:
 *
 *   · `TWILIO_AUTH_TOKEN`  → validar la FIRMA de los webhooks (HMAC). No sale
 *     de la API: solo se compara.
 *   · `TWILIO_API_KEY` +
 *     `TWILIO_API_SECRET` → las llamadas salientes a la API REST y la
 *     descarga de medios (HTTP Basic Auth). Las API Keys son la vía
 *     recomendada por Twilio: se pueden revocar y limitar por recurso.
 */

import twilio from 'twilio'

type Client = ReturnType<typeof twilio>

export interface TwilioSettings {
  accountSid: string
  apiKey: string
  apiSecret: string
  authToken: string
  /** `whatsapp:+12058946147`: el prefijo es lo que distingue un canal. */
  from: string
}

/** Falta configuración de Twilio. La ruta la traduce a 503. */
export class TwilioNotConfiguredError extends Error {
  missing: string[]
  constructor(missing: string[]) {
    super(`Twilio no está configurado (falta: ${missing.join(', ')})`)
    this.name = 'TwilioNotConfiguredError'
    this.missing = missing
  }
}

/**
 * La configuración completa, o un error que dice QUÉ falta. No devuelve un
 * objeto a medias: un cliente sin `authToken` firmaría webhooks sin poder
 * validarlos.
 */
export function twilioSettings(): TwilioSettings {
  const missing: string[] = []
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim()
  const apiKey = process.env.TWILIO_API_KEY?.trim()
  const apiSecret = process.env.TWILIO_API_SECRET?.trim()
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim()
  const rawFrom = process.env.TWILIO_WHATSAPP_FROM?.trim()
  if (!accountSid) missing.push('TWILIO_ACCOUNT_SID')
  if (!apiKey) missing.push('TWILIO_API_KEY')
  if (!apiSecret) missing.push('TWILIO_API_SECRET')
  if (!authToken) missing.push('TWILIO_AUTH_TOKEN')
  if (!rawFrom) missing.push('TWILIO_WHATSAPP_FROM')
  if (missing.length > 0) throw new TwilioNotConfiguredError(missing)

  // El prefijo `whatsapp:` es lo que hace que Twilio trate la dirección como
  // un canal de WhatsApp y no como un SMS.
  const from = rawFrom!.startsWith('whatsapp:') ? rawFrom! : `whatsapp:${rawFrom!}`
  return { accountSid: accountSid!, apiKey: apiKey!, apiSecret: apiSecret!, authToken: authToken!, from }
}

/** La dirección de WhatsApp de un teléfono: `whatsapp:+525551234567`. */
export function whatsappAddress(phone: string): string {
  const e164 = phone.trim().replace(/^whatsapp:/, '')
  return `whatsapp:${e164}`
}

/**
 * La URL pública donde Twilio deja el estado de los mensajes salientes, o
 * `undefined` si no hay URL pública configurada (entonces no se pide el
 * estado: el envío funciona igual, solo no se reporta).
 */
export function statusCallbackUrl(): string | undefined {
  const base = process.env.WEBHOOK_BASE_URL?.trim()
  if (!base) return undefined
  try {
    return new URL('/api/webhooks/twilio/status', base).toString()
  } catch {
    return undefined
  }
}

let cached: { key: string; client: Client } | undefined

/**
 * El cliente, reutilizado para no abrir una conexión por mensaje. Se
 * invalida si cambian las credenciales (en las pruebas, sobre todo).
 */
export function twilioClient(): Client {
  const settings = twilioSettings()
  const key = `${settings.accountSid}:${settings.apiKey}`
  if (!cached || cached.key !== key) {
    cached = {
      key,
      client: twilio(settings.apiKey, settings.apiSecret, {
        accountSid: settings.accountSid,
        // Un 429 de Twilio se reintenta solo, con espera creciente.
        autoRetry: true,
        maxRetries: 3,
        // Las conexiones se reutilizan: sin esto, cada mensaje abre y cierra
        // un socket TLS.
        keepAlive: true,
        timeout: 30_000,
      }),
    }
  }
  return cached.client
}

/** El código numérico de Twilio, si el fallo lo trae. */
export function twilioErrorCode(error: unknown): number | null {
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? code : null
}

/**
 * Todo lo que Twilio dice de un fallo, sin adivinar.
 *
 * El código es lo que permite distinguir una credencial que no autentica de
 * un remitente dado de baja; el mensaje es lo que permite entenderlo sin
 * abrir la consola. Sin esto, el error se traga y el operador investiga la
 * causa equivocada.
 */
export interface TwilioErrorDetails {
  /** El código de Twilio (8001, 21211, 63016…). `null` si no lo trae. */
  code: number | null
  /** El estado HTTP de la respuesta de Twilio. `null` si no lo trae. */
  status: number | null
  /** El mensaje de Twilio. `null` si no lo trae. */
  message: string | null
  /** La URL de la documentación del error. `null` si no la trae. */
  more_info: string | null
}

export function twilioErrorDetails(error: unknown): TwilioErrorDetails {
  const e = (error ?? {}) as {
    code?: unknown
    status?: unknown
    message?: unknown
    moreInfo?: unknown
  }
  return {
    code: typeof e.code === 'number' ? e.code : null,
    status: typeof e.status === 'number' ? e.status : null,
    message: typeof e.message === 'string' ? e.message : null,
    more_info: typeof e.moreInfo === 'string' ? e.moreInfo : null,
  }
}
