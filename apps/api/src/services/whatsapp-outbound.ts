/**
 * Envío de una respuesta saliente a WhatsApp.
 *
 * El orden importa y no es negociable:
 *
 *   1. Se valida la VENTANA DE ATENCIÓN (24 h desde el último mensaje del
 *      cliente). Fuera de la ventana, Meta no admite texto libre: se
 *      necesita una plantilla aprobada. Se comprueba ANTES de escribir nada,
 *      para no dejar un mensaje que nunca salió.
 *   2. Se REGISTRA el mensaje con `append_outbound_message`, que valida la
 *      asignación del chat en la misma transacción. Si el agente ya no es el
 *      titular, no se escribe nada — y por tanto no se envía nada.
 *   3. Se ENVÍA a Twilio. Si el envío falla, el registro queda marcado como
 *      `failed`: el agente ve que no salió, en vez de un envío fantasma.
 *
 * La fila se escribe antes del envío a propósito: primero se comprueba que
 * el agente tiene el derecho de escribir, después se manda. Al revés, un
 * agente que perdió el chat igual habría mandando el mensaje al cliente.
 */

import { isChatPdf, storeChatFile } from './chat-media'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  appendOutboundMessage,
  assertCanWriteToConversation,
  type MessageRow,
} from './conversations'
import {
  statusCallbackUrl,
  twilioClient,
  twilioErrorDetails,
  twilioSettings,
  whatsappAddress,
  TwilioNotConfiguredError,
} from '@/lib/twilio'

/** Error con la forma del repo: `status` + `code`. La ruta lo traduce. */
export class WhatsappOutboundError extends Error {
  status: number
  code: string
  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'WhatsappOutboundError'
    this.code = code
    this.status = status
  }
}

/** Meta: 24 horas desde el último mensaje del cliente. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000

/** Error de Twilio: el mensaje va fuera de la ventana de atención. */
const OUTSIDE_WINDOW = 63016

/**
 * Los fallos de Twilio que significan cosas DISTINTAS.
 *
 * Antes, cualquier error de Twilio salía con el mismo texto ("revisa el
 * estado del remitente y los límites de la cuenta"). Eso manda al operador a
 * la consola cuando el problema real es que la credencial no autentica: la
 * app señalaba la causa equivocada y el diagnóstico se iba a otro lado.
 */
const TWILIO_AUTH_CODES = new Set([8001, 8005, 20002, 20003, 20005])
const TWILIO_SENDER_CODES = new Set([21211, 13126, 21617])
const TWILIO_NOT_ALLOWED_CODES = new Set([21408, 21610, 21614])
const TWILIO_LIMIT_CODES = new Set([22371, 63051])

/** El fallo ya clasificado: qué se le dice al agente y con qué código. */
interface TwilioFailure {
  code: string
  status: number
  message: string
}

/**
 * Traduce el fallo de Twilio al código del CRM.
 *
 * El 503 es para "este entorno no puede hablar con Twilio" (credencial
 * ausente o inválida) y el 502 para "Twilio respondió y rechazó el envío"
 * (remitente, destinatario, límites). La ventana cerrada conserva su 409.
 */
function classifyTwilioFailure(error: unknown): TwilioFailure {
  const details = twilioErrorDetails(error)
  const code = details.code

  if (code !== null && TWILIO_AUTH_CODES.has(code)) {
    return {
      code: 'twilio_unauthorized',
      status: 503,
      message:
        'Las credenciales de Twilio no son válidas: la API Key no autentica. Revisa TWILIO_API_KEY y TWILIO_API_SECRET del entorno.',
    }
  }
  // Sin código pero con 401, la credencial es lo único que puede fallar así.
  if (code === null && details.status === 401) {
    return {
      code: 'twilio_unauthorized',
      status: 503,
      message:
        'Las credenciales de Twilio no son válidas: la API Key no autentica. Revisa TWILIO_API_KEY y TWILIO_API_SECRET del entorno.',
    }
  }
  if (code !== null && TWILIO_SENDER_CODES.has(code)) {
    return {
      code: 'sender_not_registered',
      status: 502,
      message:
        'El número remitente no está registrado como remitente de WhatsApp en la cuenta de Twilio. Revisa el alta del número.',
    }
  }
  if (code !== null && TWILIO_NOT_ALLOWED_CODES.has(code)) {
    return {
      code: 'sender_not_allowed',
      status: 502,
      message:
        'El remitente no puede escribir a este número. En una cuenta de prueba, el destinatario tiene que estar verificado.',
    }
  }
  if (code !== null && TWILIO_LIMIT_CODES.has(code)) {
    return {
      code: 'account_limit',
      status: 502,
      message:
        'La cuenta de Twilio alcanzó su límite de mensajes, o Meta desactivó el remitente. Revisa el estado del remitente y los límites de la cuenta.',
    }
  }
  if (code === OUTSIDE_WINDOW) {
    return {
      code: 'window_closed',
      status: 409,
      message:
        'La ventana de atención de 24 horas está cerrada: WhatsApp exige una plantilla aprobada.',
    }
  }
  return {
    code: 'send_failed',
    status: 502,
    message: 'Twilio no pudo enviar el mensaje. Revisa el estado del remitente y los límites de la cuenta.',
  }
}

/** Fixed, pre-approved WhatsApp text template. No user-controlled variables. */
export async function configuredStartTemplate() {
  const sid = process.env.TWILIO_START_TEMPLATE_SID?.trim() ?? ''
  if (!/^HX[0-9a-f]{32}$/i.test(sid)) return null
  const context = twilioClient().content.v1.contents(sid)
  const [content, approval] = await Promise.all([context.fetch(), context.approvalFetch.get().fetch()])
  const type = content.types?.['twilio/text'] as { body?: string } | undefined
  const body = type?.body
  if (String(approval.whatsapp?.status).toLowerCase() !== 'approved' ||
      Object.keys(content.types ?? {}).length !== 1 || Object.keys(content.variables ?? {}).length ||
      typeof body !== 'string' || !body.trim() || body.length > 1024 || /[{}]/.test(body)) return null
  return { sid, body }
}

export interface OutboundReplyResult {
  message: MessageRow
  twilio_sid: string
  twilio_status: MessageRow['twilio_status']
}

/** Los estados que la columna admite; lo demás se guarda como `queued`. */
const ALLOWED_STATUS = new Set(['queued', 'sent', 'delivered', 'read', 'failed'])
function normalizeStatus(status: string | null | undefined): MessageRow['twilio_status'] {
  if (!status) return 'queued'
  return ALLOWED_STATUS.has(status) ? (status as MessageRow['twilio_status']) : 'queued'
}

/**
 * El último mensaje ENTRANTE de la conversación. La ventana de atención se
 * cuenta desde ahí, no desde el último mensaje en general: una respuesta
 * nuestra no la reinicia.
 */
async function lastInboundAt(conversationId: string): Promise<string | null> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('messages')
    .select('created_at')
    .eq('conversation_id', conversationId)
    .eq('direction', 'in')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return (data as { created_at?: string } | null)?.created_at ?? null
}

/** El teléfono del cliente, en E.164. Sin teléfono no hay a quién escribir. */
async function contactPhone(conversationId: string): Promise<string | null> {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from('conversations')
    .select('contact:contacts(whatsapp_number)')
    .eq('id', conversationId)
    .maybeSingle()
  if (error) throw error
  const contact = (data as { contact?: { whatsapp_number?: string } | null } | null)?.contact
  return contact?.whatsapp_number ?? null
}

/** El mensaje queda con el `MessageSid` y el estado real de Twilio. */
async function markSent(messageId: string, sid: string, status: MessageRow['twilio_status']): Promise<void> {
  const admin = createSupabaseAdminClient()
  const { error } = await admin.from('messages').update({ twilio_sid: sid, twilio_status: status }).eq('id', messageId)
  if (error) throw error
}

/** El mensaje queda marcado como fallido: el agente ve que no salió. */
async function markFailed(messageId: string): Promise<void> {
  const admin = createSupabaseAdminClient()
  const { error } = await admin
    .from('messages')
    .update({ twilio_status: 'failed' })
    .eq('id', messageId)
    .is('twilio_sid', null)
  if (error) throw error
}

/**
 * Envía la respuesta del agente al cliente.
 *
 * @throws {WhatsappOutboundError} con `status` + `code`:
 *   · `twilio_not_configured` (503) — faltan credenciales.
 *   · `twilio_unauthorized` (503) — las credenciales existen pero no autentican.
 *   · `window_closed` (409) — el cliente no escribió hace más de 24 h.
 *   · `contact_without_phone` (422) — el cliente no tiene teléfono.
 *   · `sender_not_registered` (502) — el número no es remitente en la cuenta.
 *   · `sender_not_allowed` (502) — el remitente no puede escribir a ese número.
 *   · `account_limit` (502) — límite de la cuenta o remitente desactivado.
 *   · `send_failed` (502) — Twilio rechazó el envío y no se pudo clasificar.
 */
export async function sendOutboundReply(input: {
  conversation_id: string
  body: string
  sent_by_id: string
  actor_role: string
  file?: File
  start_template?: { confirmed_body: string; opt_in: true }
}): Promise<OutboundReplyResult> {
  // 0 · La AUTORIZACIÓN va primero, y es una lectura. Si el actor no es el
  //     titular, el error tiene que ser `assignment_changed`: si se
  //     comprobaran antes la ventana o la configuración de Twilio, el ajeno
  //     recibiría un 503 o un 409 de ventana, y el control de seguridad no
  //     probaría lo que dice probar. La escritura vuelve a validar con el
  //     chat bloqueado: esta comprobación es la UX, el SQL es la puerta.
  await assertCanWriteToConversation({
    conversation_id: input.conversation_id,
    actor_id: input.sent_by_id,
    actor_role: input.actor_role,
  })

  let template: Awaited<ReturnType<typeof configuredStartTemplate>> = null
  if (input.start_template) {
    if (input.start_template.opt_in !== true || input.file || input.body) {
      throw new WhatsappOutboundError('template_unavailable', 'Confirma la autorización del destinatario y envía únicamente la plantilla.', 400)
    }
    try { template = await configuredStartTemplate() }
    catch { throw new WhatsappOutboundError('template_unavailable', 'No se pudo verificar la plantilla aprobada en Twilio. No se envió nada.', 503) }
  }
  if (input.start_template && (!template || template.body !== input.start_template.confirmed_body ||
      input.start_template.opt_in !== true || input.file || input.body)) {
    throw new WhatsappOutboundError('template_unavailable', 'La plantilla no está disponible o cambió. Confirma nuevamente la autorización del destinatario.', 409)
  }

  // 1 · La ventana de atención se comprueba antes de escribir nada.
  const inbound = template ? null : await lastInboundAt(input.conversation_id)
  if (!template && !inbound) {
    throw new WhatsappOutboundError(
      'window_closed',
      'Ese cliente no ha escrito en las últimas 24 horas: WhatsApp exige una plantilla aprobada.',
      409,
    )
  }
  const elapsed = inbound ? Date.now() - new Date(inbound).getTime() : Infinity
  if (!template && (!Number.isFinite(elapsed) || elapsed >= SERVICE_WINDOW_MS)) {
    throw new WhatsappOutboundError(
      'window_closed',
      'La ventana de atención de 24 horas está cerrada: WhatsApp exige una plantilla aprobada.',
      409,
    )
  }

  const phone = await contactPhone(input.conversation_id)
  if (!phone) {
    throw new WhatsappOutboundError('contact_without_phone', 'El cliente no tiene teléfono registrado.', 422)
  }

  let settings
  try {
    settings = twilioSettings()
  } catch (error) {
    if (error instanceof TwilioNotConfiguredError) {
      throw new WhatsappOutboundError('twilio_not_configured', 'Twilio no está configurado en este entorno.', 503)
    }
    throw error
  }

  // 2 · El registro valida la asignación del chat en la misma transacción:
  // si el agente ya no es el titular, esto falla y no se envía nada.
  // Twilio no admite texto en el mismo mensaje de WhatsApp que un PDF.
  if (input.file && isChatPdf(input.file) && input.body.trim()) {
    throw new WhatsappOutboundError('pdf_caption_unsupported', 'Envía el PDF y el texto por separado.', 400)
  }
  const attachment = input.file ? await storeChatFile(input.conversation_id, input.file) : null
  const message = await appendOutboundMessage({
    conversation_id: input.conversation_id,
    body: template?.body || input.body || 'Archivo multimedia',
    sent_by_id: input.sent_by_id,
    ...(attachment && { media_paths: [attachment.path] }),
  }).catch(async error => {
    if (attachment) await createSupabaseAdminClient().storage.from('whatsapp-media').remove([attachment.path])
    throw error
  })

  // A template requires affirmative recipient consent. Record the actor,
  // conversation, message, and template without the phone number or text.
  if (template) console.info('[whatsapp-outbound] template_opt_in_confirmed', {
    actor_id: input.sent_by_id, conversation_id: input.conversation_id,
    message_id: message.id, template_sid: template.sid, confirmed_at: new Date().toISOString(),
  })

  // 3 · El envío a Twilio.
  let created: { sid: string; status?: string | null }
  try {
    const client = twilioClient()
    created = await client.messages.create({
      from: settings.from,
      to: whatsappAddress(phone),
      ...(template ? { contentSid: template.sid } : input.body ? { body: input.body } : {}),
      ...(attachment && { mediaUrl: [attachment.url] }),
      ...(statusCallbackUrl() ? { statusCallback: statusCallbackUrl() } : {}),
    })
  } catch (error) {
    await markFailed(message.id).catch(() => undefined)
    const failure = classifyTwilioFailure(error)
    const details = twilioErrorDetails(error)
    // El error REAL de Twilio queda en el log del servidor. Antes se tragaba
    // entero: el único rastro era un texto genérico que culpaba al remitente,
    // y un rechazo de credenciales se veía igual que un remitente dado de
    // baja. Sin este log, el diagnóstico es a ciegas.
    // eslint-disable-next-line no-console
    console.error(
      `[whatsapp-outbound] Twilio rechazó el envío (código ${details.code ?? 'sin código'}: ${details.message ?? 'sin mensaje'})`,
      {
        conversation_id: input.conversation_id,
        message_id: message.id,
        twilio_code: details.code,
        twilio_status: details.status,
        twilio_message: details.message,
        twilio_more_info: details.more_info,
        reported_as: failure.code,
      },
    )
    throw new WhatsappOutboundError(failure.code, failure.message, failure.status)
  }

  // 4 · El `MessageSid` se registra DESPUÉS del envío, y es un paso aparte.
  //
  //     Por qué: si el envío SALIÓ y falla la escritura, el mensaje está en
  //     WhatsApp. Marcarlo `failed` sería mentir: el agente vería que no
  //     salió y lo mandaría otra vez (y el cliente recibiría el doble). Por
  //     eso el fallo de registro NO se mezcla con el fallo de envío: sale
  //     con su propio código y con el `MessageSid` en el log del servidor,
  //     que es lo que permite reconciliar a mano.
  const status = normalizeStatus(created.status)
  try {
    await markSent(message.id, created.sid, status)
  } catch (error) {
    console.error('[whatsapp-outbound] el mensaje salió pero no se pudo registrar su MessageSid', {
      message_id: message.id,
      twilio_sid: created.sid,
      error: (error as Error).message,
    })
    throw new WhatsappOutboundError(
      'send_unrecorded',
      'El mensaje salió a WhatsApp pero no se pudo registrar su estado: no lo mandes otra vez.',
      500,
    )
  }

  return {
    message: { ...message, twilio_sid: created.sid, twilio_status: status },
    twilio_sid: created.sid,
    twilio_status: status,
  }
}

