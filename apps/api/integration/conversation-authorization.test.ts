import { describe, it, expect, beforeAll, vi } from 'vitest'
import 'dotenv/config'
import { createClient } from '@supabase/supabase-js'
import { loginSession } from '../scripts/lib/session'

/**
 * El envio a Twilio se SIMULA; la base de datos es la real.
 *
 * El endpoint de respuesta manda a WhatsApp de verdad, y el CI no tiene
 * credenciales de Twilio (ni deberia: la prueba no puede mandar mensajes a
 * un cliente). Asi que el camino feliz se ejercita EN PROCESO, contra la
 * base real, con el cliente de Twilio simulado: lo que se prueba es que la
 * autorizacion deja pasar al titular y que el mensaje queda guardado con su
 * MessageSid. Por HTTP, la puerta se comprueba con lo que el CI puede
 * probar: que un actor sin permiso recibe 409 y que no se guarda nada.
 */
const mockTwilioCreate = vi.hoisted(() => {
  // Cada envio necesita su PROPIO MessageSid: `messages.twilio_sid` es UNICO
  // en la base, asi que reutilizar el mismo sid en dos envios hace fallar la
  // segunda escritura (y la prueba mediria el error de la base, no el
  // comportamiento del envio).
  let n = 0
  return vi.fn(async () => {
    n += 1
    return { sid: `SMe2e${String(n).padStart(28, '0')}`, status: 'queued' }
  })
})

vi.mock('@/lib/twilio', () => ({
  twilioSettings: () => ({
    accountSid: 'AC00000000000000000000000000000000',
    apiKey: 'SK00000000000000000000000000000000',
    apiSecret: 'e2e',
    authToken: 'e2e',
    from: 'whatsapp:+12058946147',
  }),
  twilioClient: () => ({ messages: { create: mockTwilioCreate } }),
  statusCallbackUrl: () => undefined,
  whatsappAddress: (phone: string) => `whatsapp:${phone.replace(/^whatsapp:/, '')}`,
  twilioErrorCode: () => null,
  TwilioNotConfiguredError: class TwilioNotConfiguredError extends Error {},
}))

const { sendOutboundReply } = await import('../src/services/whatsapp-outbound')

/**
 * PR #2 · Autorización de conversaciones y adjuntos — aceptación con datos
 * SINTÉTICOS contra una base real.
 *
 * Sin mocks: habla con la API que está corriendo (JWT sintético) y con la
 * base por `service_role` solo para leer y comprobar. Cada prueba responde a
 * una pregunta de control:
 *
 *   MENSAJES     · ¿Quién puede escribir en un chat? ¿Qué pasa si el chat
 *                  cambió de titular mientras el agente redactaba?
 *   TRANSFERENCIAS · ¿La transferencia exige permiso, motivo y versión? ¿Queda
 *                  auditada en la MISMA transacción? ¿Dos peticiones con la
 *                  misma versión producen un solo cambio?
 *   ADJUNTOS     · ¿Puede un agente ajeno listar, leer, descargar o borrar los
 *                  adjuntos de un ticket que no es suyo?
 *   POR CHAT     · La visibilidad es POR ADJUNTO: un ticket con evidencia de
 *                  dos chats muestra al titular las dos, y a quien solo
 *                  atiende un chat, sólo la de ese chat (listado, vista previa
 *                  y descarga).
 *   CONSERVACIÓN · Desvincular nunca borra el archivo; el borrado físico es una
 *                  operación autorizada que comprueba referencias y ventana de
 *                  conservación, y deja bitácora.
 *   RE-AUTORIZACIÓN · El agente que pierde el chat o el permiso ya no puede
 *                  descargar: la API lo comprueba en cada petición.
 *
 * Una puerta que no puede ejecutarse NO es una puerta verde: si el entorno
 * falta y los controles son obligatorios (`E2E_CONTROLS_REQUIRED=1`, que es lo
 * que hace el CI), la suite FALLA en vez de omitirse.
 */

const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3000'
const SB_URL = process.env.SUPABASE_URL
const PUBLISHABLE = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
const SERVICE = process.env.SUPABASE_SECRET_KEY
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL
const AGENT_EMAIL = process.env.E2E_AGENT_EMAIL
const AGENT2_EMAIL = process.env.E2E_AGENT2_EMAIL
/**
 * Correo unico por corrida: la cuenta se crea por la API del CRM y el CRM
 * no tiene baja de cuenta, asi que un correo fijo dejaria una cuenta
 * impagable de la corrida anterior y el alta siguiente fallaria.
 */
const RUN = Math.random().toString(36).slice(2, 10)
/** Agente sin acceso a nada: sirve para comprobar que los controles niegan. */
const OUTSIDER_EMAIL = `e2e.outsider.${RUN}@example.test`
/**
 * Agente con un rol PROPIO y temporal: primero puede leer sus adjuntos y
 * después se le quita el permiso (o el chat). Es el control de "la siguiente
 * descarga vuelve a comprobar la autorización".
 */
const TEMP_EMAIL = `e2e.temp.${RUN}@example.test`
const TEMP_ROLE_KEY = 'e2e_temporal'
const PASSWORD = process.env.E2E_PASSWORD

const enabled = Boolean(
  SB_URL && PUBLISHABLE && SERVICE && ADMIN_EMAIL && AGENT_EMAIL && AGENT2_EMAIL && PASSWORD,
)
const required = process.env.E2E_CONTROLS_REQUIRED === '1'

if (!enabled && required) {
  console.warn(
    '[pr2] Controles obligatorios sin entorno: la suite FALLA en vez de omitirse.',
  )
}

async function signIn(email: string, password: string): Promise<string> {
  // La sesión del CRM es propia: cookie opaca emitida por la API.
  return loginSession(email, password)
}

async function api(
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Cookie: token,
      'Content-Type': 'application/json',
      // La API exige el origen de la SPA en toda mutacion: la sesion es una
      // cookie propia y un comodin filtraria la sesion a cualquier sitio. El
      // navegador lo manda solo; esta prueba habla por HTTP y debe hacerlo
      // igual, o el guard de origen (capa de auth) responde 403
      // `origin_rejected`.
      Origin: process.env.CRM_WEB_ORIGIN ?? 'http://localhost:5173',
    },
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

/**
 * La respuesta CRUDA: la descarga de un adjunto devuelve BYTES, no JSON.
 * Con `api` el cuerpo binario no se puede ni leer ni comparar.
 */
async function apiRaw(
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Cookie: token,
      'Content-Type': 'application/json',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

const suite = enabled ? describe : required ? describe : describe.skip

suite('PR2 · autorización de conversaciones y adjuntos', () => {
  let adminToken = ''
  let agentToken = ''
  let agent2Token = ''
  let outsiderToken = ''
  let adminId = ''
  let agentId = ''
  let agent2Id = ''
  let outsiderId = ''
  let service: ReturnType<typeof createClient>

  /** Fixtures: un cliente, un ticket con titular y un chat con titular. */
  let contactId = ''
  let categoryId = ''
  let chatId = '' // titular: agentId
  let queueChatId = '' // sin titular
  let ticketId = '' // titular: agentId
  let messageId = ''
  let mediaPath = ''
  const mediaContent = 'Contenido sintético del adjunto.\nsegunda línea\n'

  // Fixtures de los controles de adjuntos por chat y de la purga.
  let chatTwoA = '' // titular: agentId
  let chatTwoB = '' // titular: agent2Id
  let ticketTwo = '' // titular: agentId, evidencia de DOS chats
  let ticketOther = '' // titular: agentId, el MISMO mensaje que ticketTwo
  let messageTwoA = ''
  let messageTwoB = ''
  let pathTwoA = ''
  let pathTwoB = ''
  let messagePurge = ''
  let pathPurge = ''
  const mediaTwoContent = 'Contenido sintético del adjunto (dos chats).\n'

  // Fixtures del agente que pierde el acceso.
  let tempAgentId = ''
  let tempToken = ''
  let tempRoleId = ''
  let chatTemp1 = ''
  let chatTemp2 = ''
  let ticketTemp = ''
  let messageTemp1 = ''
  let messageTemp2 = ''
  let pathTemp1 = ''
  let pathTemp2 = ''

  beforeAll(async () => {
    if (!enabled) {
      throw new Error(
        'Los controles de autorización son obligatorios y no hay entorno: ' +
          'falta SUPABASE_URL, la clave publicable, service_role o las credenciales sintéticas.',
      )
    }
    service = createClient(SB_URL!, SERVICE!, { auth: { persistSession: false } })

    adminToken = await signIn(ADMIN_EMAIL!, PASSWORD!)
    agentToken = await signIn(AGENT_EMAIL!, PASSWORD!)
    agent2Token = await signIn(AGENT2_EMAIL!, PASSWORD!)

    // El agente ajeno: existe, tiene permisos de soporte y no tiene acceso a
    // ningún ticket ni a ningún chat de esta suite.
    //
    // El alta va por la API del CRM (`POST /api/users`), no por el cliente
    // de Supabase: la cuenta vive en `crm_identity.users` y el camino viejo
    // (`auth.users`) ya no inscribe nada — el alta es UNA transacción con
    // `crm_identity.create_account`, identidad primero y perfil después.
    const outsider = await api(adminToken, '/api/users', {
      method: 'POST',
      body: {
        email: OUTSIDER_EMAIL,
        password: PASSWORD!,
        display_name: 'E2E Agente Ajeno',
        role_key: 'soporte',
      },
    })
    if (outsider.status !== 201) {
      throw new Error(`outsider: HTTP ${outsider.status} ${JSON.stringify(outsider.body)}`)
    }
    outsiderId = outsider.body?.data?.id
    outsiderToken = await signIn(OUTSIDER_EMAIL, PASSWORD!)

    const me = await api(agentToken, '/api/me')
    agentId = me.body?.data?.id
    const me2 = await api(agent2Token, '/api/me')
    agent2Id = me2.body?.data?.id
    const meAdmin = await api(adminToken, '/api/me')
    adminId = meAdmin.body?.data?.id
    expect(agentId).toBeTruthy()
    expect(agent2Id).toBeTruthy()
    expect(adminId).toBeTruthy()

    // Un cliente sintético propio de esta suite.
    const phone = '+5255500099' + String(Date.now() % 10000).padStart(4, '0')
    const { data: contact, error: cErr } = await service
      .from('contacts')
      .insert({ whatsapp_number: phone, name: 'Cliente de controles', country: 'MX' })
      .select('id')
      .single<{ id: string }>()
    if (cErr) throw new Error(`contacts: ${cErr.message}`)
    contactId = contact.id

    const { data: category } = await service
      .from('categories')
      .select('id')
      .limit(1)
      .maybeSingle<{ id: string }>()
    categoryId = category?.id ?? ''
    if (!categoryId) throw new Error('no hay categoría sintética: corre la semilla')

    // Un chat con titular y otros controles en canales sintéticos distintos;
    // se conserva un solo hilo activo de WhatsApp para este cliente.
    const { data: chat, error: chErr } = await service
      .from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: agentId, status: 'open' })
      .select('id, assignment_version')
      .single<{ id: string; assignment_version: number }>()
    if (chErr) throw new Error(`conversations: ${chErr.message}`)
    chatId = chat.id

    const { data: queueChat, error: qErr } = await service
      .from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: null, status: 'open', channel: 'synthetic-auth-2' })
      .select('id')
      .single<{ id: string }>()
    if (qErr) throw new Error(`conversations (cola): ${qErr.message}`)
    queueChatId = queueChat.id

    // Un ticket con titular conocido (el agente A).
    const { data: ticket, error: tErr } = await service
      .from('tickets')
      .insert({
        contact_id: contactId,
        category_id: categoryId,
        assigned_to: agentId,
        name: 'Ticket de controles',
        description: { type: 'doc', content: [] },
        description_plain: 'Ticket de controles',
        status: 'open',
        created_by: agentId,
      })
      .select('id')
      .single<{ id: string }>()
    if (tErr) throw new Error(`tickets: ${tErr.message}`)
    ticketId = ticket.id

    // El archivo sintético, con contenido, en el bucket de la app.
    mediaPath = `attachments/${chatId}/evidencia.txt`
    const { error: upErr } = await service.storage
      .from('whatsapp-media')
      .upload(mediaPath, mediaContent, { contentType: 'text/plain', upsert: true })
    if (upErr) throw new Error(`storage: ${upErr.message}`)

    // El mensaje que lleva el archivo, en el chat de A.
    const { data: message, error: mErr } = await service
      .from('messages')
      .insert({
        conversation_id: chatId,
        direction: 'in',
        body: 'Mensaje con evidencia',
        media_urls: [mediaPath],
      })
      .select('id')
      .single<{ id: string }>()
    if (mErr) throw new Error(`messages: ${mErr.message}`)
    messageId = message.id

    const { error: aErr } = await service.from('ticket_message_attachments').insert({
      ticket_id: ticketId,
      message_id: messageId,
      attached_by: agentId,
      note: 'evidencia de control',
    })
    if (aErr) throw new Error(`ticket_message_attachments: ${aErr.message}`)

    // -----------------------------------------------------------------
    // Evidencia aislada POR CHAT: un ticket con mensajes de dos chats.
    // -----------------------------------------------------------------
    const { data: chatA, error: cAErr } = await service
      .from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: agentId, status: 'open', channel: 'synthetic-auth-3' })
      .select('id')
      .single<{ id: string }>()
    if (cAErr) throw new Error(`conversations (A): ${cAErr.message}`)
    chatTwoA = chatA.id

    const { data: chatB, error: cBErr } = await service
      .from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: agent2Id, status: 'open', channel: 'synthetic-auth-4' })
      .select('id')
      .single<{ id: string }>()
    if (cBErr) throw new Error(`conversations (B): ${cBErr.message}`)
    chatTwoB = chatB.id

    const { data: tTwo, error: tTwoErr } = await service
      .from('tickets')
      .insert({
        contact_id: contactId,
        category_id: categoryId,
        assigned_to: agentId,
        name: 'e2e.Ticket de evidencia (dos chats)',
        description: { type: 'doc', content: [] },
        description_plain: 'Ticket de evidencia (dos chats)',
        status: 'open',
        created_by: agentId,
      })
      .select('id')
      .single<{ id: string }>()
    if (tTwoErr) throw new Error(`tickets (dos chats): ${tTwoErr.message}`)
    ticketTwo = tTwo.id

    const { data: tOther, error: tOtherErr } = await service
      .from('tickets')
      .insert({
        contact_id: contactId,
        category_id: categoryId,
        assigned_to: agentId,
        name: 'e2e.Ticket de evidencia (mismo archivo)',
        description: { type: 'doc', content: [] },
        description_plain: 'Ticket de evidencia (mismo archivo)',
        status: 'open',
        created_by: agentId,
      })
      .select('id')
      .single<{ id: string }>()
    if (tOtherErr) throw new Error(`tickets (mismo archivo): ${tOtherErr.message}`)
    ticketOther = tOther.id

    pathTwoA = `attachments/${chatTwoA}/evidencia-a.txt`
    pathTwoB = `attachments/${chatTwoB}/evidencia-b.txt`
    await uploadFixture(pathTwoA, mediaTwoContent)
    await uploadFixture(pathTwoB, mediaTwoContent)

    const { data: mA, error: mAErr } = await service
      .from('messages')
      .insert({
        conversation_id: chatTwoA,
        direction: 'in',
        body: 'Evidencia del chat A',
        media_urls: [pathTwoA],
      })
      .select('id')
      .single<{ id: string }>()
    if (mAErr) throw new Error(`messages (A): ${mAErr.message}`)
    messageTwoA = mA.id

    const { data: mB, error: mBErr } = await service
      .from('messages')
      .insert({
        conversation_id: chatTwoB,
        direction: 'in',
        body: 'Evidencia del chat B',
        media_urls: [pathTwoB],
      })
      .select('id')
      .single<{ id: string }>()
    if (mBErr) throw new Error(`messages (B): ${mBErr.message}`)
    messageTwoB = mB.id

    // El MISMO mensaje queda en DOS tickets: el mismo archivo, dos
    // referencias. Desvincularlo del primero no puede romper el segundo.
    for (const t of [ticketTwo, ticketOther]) {
      const { error } = await service.from('ticket_message_attachments').insert({
        ticket_id: t,
        message_id: messageTwoA,
        attached_by: agentId,
      })
      if (error) throw new Error(`ticket_message_attachments (${t}): ${error.message}`)
    }
    const { error: linkBErr } = await service
      .from('ticket_message_attachments')
      .insert({ ticket_id: ticketTwo, message_id: messageTwoB, attached_by: agentId })
    if (linkBErr) throw new Error(`ticket_message_attachments (B): ${linkBErr.message}`)

    // El mensaje cuyo archivo se va a purgar.
    pathPurge = `attachments/${chatTwoB}/evidencia-purga.txt`
    await uploadFixture(pathPurge, mediaTwoContent)
    const { data: mP, error: mPErr } = await service
      .from('messages')
      .insert({
        conversation_id: chatTwoB,
        direction: 'in',
        body: 'Evidencia para purgar',
        media_urls: [pathPurge],
      })
      .select('id')
      .single<{ id: string }>()
    if (mPErr) throw new Error(`messages (purga): ${mPErr.message}`)
    messagePurge = mP.id
    const { error: linkPErr } = await service
      .from('ticket_message_attachments')
      .insert({ ticket_id: ticketTwo, message_id: messagePurge, attached_by: agentId })
    if (linkPErr) throw new Error(`ticket_message_attachments (purga): ${linkPErr.message}`)

    // -----------------------------------------------------------------
    // El agente que pierde el acceso: rol propio, chats propios.
    // -----------------------------------------------------------------
    // El rol va PRIMERO: el alta por la API valida que el rol exista.
    const { data: existingTempRole } = await service
      .from('roles')
      .select('id')
      .eq('key', TEMP_ROLE_KEY)
      .maybeSingle<{ id: string }>()
    if (existingTempRole) await service.from('roles').delete().eq('id', existingTempRole.id)

    const { data: tempRole, error: tempRoleErr } = await service
      .from('roles')
      .insert({
        key: TEMP_ROLE_KEY,
        name: 'e2e.Autor temporal',
        description: 'Rol sintético para el control de pérdida de permiso',
        color: '#64748b',
        is_system: false,
        created_by: adminId,
      })
      .select('id')
      .single<{ id: string }>()
    if (tempRoleErr) throw new Error(`roles: ${tempRoleErr.message}`)
    tempRoleId = tempRole.id
    const { error: tempPermErr } = await service.from('role_permissions').insert([
      { role_id: tempRoleId, permission_key: 'ticket.read', granted_by: adminId },
      { role_id: tempRoleId, permission_key: 'ticket.reply', granted_by: adminId },
    ])
    if (tempPermErr) throw new Error(`role_permissions: ${tempPermErr.message}`)

    // El alta va por la API del CRM y pide el rol propio en la misma llamada.
    const temp = await api(adminToken, '/api/users', {
      method: 'POST',
      body: {
        email: TEMP_EMAIL,
        password: PASSWORD!,
        display_name: 'E2E Agente Temporal',
        role_key: TEMP_ROLE_KEY,
      },
    })
    if (temp.status !== 201) {
      throw new Error(`agente temporal: HTTP ${temp.status} ${JSON.stringify(temp.body)}`)
    }
    tempAgentId = temp.body?.data?.id
    tempToken = await signIn(TEMP_EMAIL, PASSWORD!)

    const { data: cT1, error: cT1Err } = await service
      .from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: tempAgentId, status: 'open', channel: 'synthetic-auth-5' })
      .select('id')
      .single<{ id: string }>()
    if (cT1Err) throw new Error(`conversations (temporal 1): ${cT1Err.message}`)
    chatTemp1 = cT1.id

    const { data: cT2, error: cT2Err } = await service
      .from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: tempAgentId, status: 'open', channel: 'synthetic-auth-6' })
      .select('id')
      .single<{ id: string }>()
    if (cT2Err) throw new Error(`conversations (temporal 2): ${cT2Err.message}`)
    chatTemp2 = cT2.id

    // El ticket lo tiene otro (el agente A): la evidencia del agente temporal
    // le llega por SU chat, no por el ticket.
    const { data: tT, error: tTErr } = await service
      .from('tickets')
      .insert({
        contact_id: contactId,
        category_id: categoryId,
        assigned_to: agentId,
        name: 'e2e.Ticket del agente temporal',
        description: { type: 'doc', content: [] },
        description_plain: 'Ticket del agente temporal',
        status: 'open',
        created_by: agentId,
      })
      .select('id')
      .single<{ id: string }>()
    if (tTErr) throw new Error(`tickets (temporal): ${tTErr.message}`)
    ticketTemp = tT.id

    pathTemp1 = `attachments/${chatTemp1}/temporal-1.txt`
    pathTemp2 = `attachments/${chatTemp2}/temporal-2.txt`
    await uploadFixture(pathTemp1, mediaTwoContent)
    await uploadFixture(pathTemp2, mediaTwoContent)

    const { data: mT1, error: mT1Err } = await service
      .from('messages')
      .insert({
        conversation_id: chatTemp1,
        direction: 'in',
        body: 'Evidencia temporal 1',
        media_urls: [pathTemp1],
      })
      .select('id')
      .single<{ id: string }>()
    if (mT1Err) throw new Error(`messages (temporal 1): ${mT1Err.message}`)
    messageTemp1 = mT1.id

    const { data: mT2, error: mT2Err } = await service
      .from('messages')
      .insert({
        conversation_id: chatTemp2,
        direction: 'in',
        body: 'Evidencia temporal 2',
        media_urls: [pathTemp2],
      })
      .select('id')
      .single<{ id: string }>()
    if (mT2Err) throw new Error(`messages (temporal 2): ${mT2Err.message}`)
    messageTemp2 = mT2.id

    for (const message of [messageTemp1, messageTemp2]) {
      const { error } = await service.from('ticket_message_attachments').insert({
        ticket_id: ticketTemp,
        message_id: message,
        attached_by: agentId,
      })
      if (error) throw new Error(`ticket_message_attachments (temporal): ${error.message}`)
    }
  })

  /** Sube un archivo sintético al bucket de la app. */
  async function uploadFixture(path: string, content: string): Promise<void> {
    const { error } = await service.storage
      .from('whatsapp-media')
      .upload(path, content, { contentType: 'text/plain', upsert: true })
    if (error) throw new Error(`storage (${path}): ${error.message}`)
  }

  async function currentVersion(conversationId: string): Promise<number> {
    const { data, error } = await service
      .from('conversations')
      .select('assignment_version')
      .eq('id', conversationId)
      .single<{ assignment_version: number }>()
    if (error) throw new Error(`assignment_version: ${error.message}`)
    return data.assignment_version
  }

  async function countMessages(body: string): Promise<number> {
    const { count, error } = await service
      .from('messages')
      .select('id', { count: 'exact' })
      .eq('body', body)
    if (error) throw new Error(`count: ${error.message}`)
    return count ?? 0
  }

  // ---------------------------------------------------------------- mensajes

  it('el titular actual abre y vincula un hilo cerrado ajeno sin heredar notas', async () => {
    const { data: archived, error } = await service.from('conversations')
      .insert({ contact_id: contactId, assigned_agent_id: agent2Id, status: 'closed', finalized_at: new Date().toISOString() })
      .select('id').single()
    if (error) throw error
    const old = `/api/conversations/${archived.id}`
    const { error: messageError } = await service.from('messages').insert({
      conversation_id: archived.id, direction: 'in', body: 'Entrega anterior',
    })
    if (messageError) throw messageError
    const history = await api(agentToken, `/api/conversations/${chatId}/closed-history`)
    expect(history.status).toBe(200)
    expect(history.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: archived.id })]))
    const detail = await api(agentToken, old)
    expect(detail.status).toBe(200)
    expect(detail.body.data.messages).toEqual(expect.arrayContaining([expect.objectContaining({ body: 'Entrega anterior' })]))
    expect((await api(outsiderToken, old)).status).toBe(403)
    expect((await api(agentToken, `${old}/notes`)).status).toBe(403)
    expect((await api(agent2Token, `${old}/notes`, { method: 'POST', body: { body: 'No debe guardarse' } })).status).toBe(409)

    const link = { method: 'POST', body: { ticket_id: ticketId, from_archive: true } }
    expect((await api(outsiderToken, `${old}/tickets`, link)).status).toBe(403)
    const saved = await api(agentToken, `${old}/tickets`, link)
    expect(saved.status).toBe(201)
    expect(saved.body.data).toMatchObject({ conversation_id: archived.id, ticket_id: ticketId, linked_by: agentId })
    const retry = await api(adminToken, `${old}/tickets`, link)
    expect(retry.body.data).toEqual(saved.body.data)
    const linked = await api(agentToken, `${old}/incidents`)
    expect(linked.status).toBe(200)
    expect(linked.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: ticketId })]))
  })

  it('busca mensajes individuales con acceso vigente y lleva al hallazgo exacto', async () => {
    // These search fixtures share one synthetic contact but must not compete
    // with its active WhatsApp attention or with one another.
    const authorizations = await service.from('conversations').insert([
      { contact_id: contactId, channel: 'synthetic-auth-search-own', assigned_agent_id: agentId, status: 'open' },
      { contact_id: contactId, channel: 'synthetic-auth-search-other', assigned_agent_id: agent2Id, status: 'open' },
      { contact_id: contactId, channel: 'synthetic-auth-search-queue', assigned_agent_id: null, status: 'open' },
    ]).select('id, assigned_agent_id')
    if (authorizations.error) throw authorizations.error
    const own = authorizations.data.find((chat) => chat.assigned_agent_id === agentId)!.id as string
    const other = authorizations.data.find((chat) => chat.assigned_agent_id === agent2Id)!.id as string
    const queue = authorizations.data.find((chat) => chat.assigned_agent_id === null)!.id as string

    const term = `hallazgo-${RUN}100%`
    const { data, error } = await service.from('messages').insert([
      ...Array.from({ length: 27 }, (_, i) => ({
        conversation_id: own,
        direction: i % 2 === 0 ? 'in' : 'out',
        body: (i === 0 ? 'a'.repeat(300) : '') + term + '-fin',
        created_at: '2026-01-01T00:00:00.123456Z',
      })),
      { conversation_id: queue, direction: 'in', body: `${term}-cola`, created_at: '2026-01-01T00:00:00Z' },
      { conversation_id: other, direction: 'in', body: `${term}-ajeno`, created_at: '2026-01-01T00:00:00Z' },
      { conversation_id: own, direction: 'in', body: `hallazgo-${RUN}100-solo-comodin`, created_at: '2026-01-01T00:00:00Z' },
    ]).select('id, conversation_id, body')
    if (error) throw error
    const anchor = data.find((message) => typeof message.body === 'string' && message.body.startsWith('aaaa'))!.id as string
    const searchPath = `/api/conversations/search?q=${encodeURIComponent(term.toUpperCase())}`
    const first = await api(agentToken, searchPath)
    expect(first.status).toBe(200)
    expect(first.body.data.items).toHaveLength(25)
    expect(first.body.data.next_cursor).toBeTruthy()
    const next = await api(agentToken, `${searchPath}&cursor=${first.body.data.next_cursor}`)
    expect(next.status).toBe(200)
    expect(next.body.data.items).toHaveLength(3)
    expect(next.body.data.next_cursor).toBeNull()
    const visible = [...first.body.data.items, ...next.body.data.items]
    expect(new Set(visible.map((message) => message.id)).size).toBe(28)
    expect(new Set(visible.map((message) => message.direction))).toEqual(new Set(['in', 'out']))
    expect(new Set(visible.map((message) => message.conversation_id))).toEqual(new Set([own, queue]))
    expect(visible.find((message) => message.id === anchor).snippet).toContain(term)
    const all = await api(adminToken, searchPath)
    expect(all.status).toBe(200)
    const allNext = await api(adminToken, `${searchPath}&cursor=${all.body.data.next_cursor}`)
    expect(allNext.body.data.items).toHaveLength(4)
    expect(allNext.body.data.items.some((message: { conversation_id: string }) => message.conversation_id === other)).toBe(true)

    const path = `/api/conversations/${own}?message=${anchor}`
    const located = await api(agentToken, path)
    expect(located.status).toBe(200)
    expect(located.body.data.messages.some((message: { id: string }) => message.id === anchor)).toBe(true)
    expect((await api(agent2Token, path)).status).toBe(403)
    // Searching the contact name is distinct from searching message content.
    const contactSearch = await api(agentToken, `/api/conversations/search?q=${encodeURIComponent('CLIENTE DE CONTROLES')}`)
    expect(contactSearch.status).toBe(200)
    const byContact = contactSearch.body.data.conversations as Array<{ id: string; contact: { id: string } }>
    const found = byContact.filter((item) => item.contact.id === contactId).map((item) => item.id)
    expect(found).toContain(own)
    expect(found).toContain(queue)
    expect(found).not.toContain(other)

    const wrongConversation = await api(agent2Token, `/api/conversations/${other}?message=${anchor}`)
    expect(wrongConversation.status).toBe(404)
    expect(wrongConversation.body.code).toBe('message_not_found')
  })

  it('lista y busca incidencias con nombres de categoría, proyecto, proceso y responsable', async () => {
    const projectName = `Logística sintética ${RUN}`
    const project = await service.from('themes').insert({ name: projectName, created_by: adminId }).select('id').single()
    if (project.error) throw project.error

    const stageName = 'Preparación sintética'
    const stage = await service.from('flows').insert({ theme_id: project.data.id, name: stageName }).select('id').single()
    if (stage.error) throw stage.error

    const category = await service.from('categories').select('name').eq('id', categoryId).single()
    if (category.error) throw category.error
    const owner = await service.from('profiles').select('display_name').eq('id', agentId).single()
    if (owner.error) throw owner.error
    const name = `metadatos-${RUN}`
    const created = await service.from('tickets').insert({
      contact_id: contactId, category_id: categoryId, assigned_to: agentId,
      theme_id: project.data.id, flow_id: stage.data.id, name,
      description: { type: 'doc', content: [] }, description_plain: 'Fixture sintética',
      priority: 'high', is_major: true, created_by: adminId,
    }).select('id').single()
    if (created.error) throw created.error

    const listed = await api(agentToken, `/api/tickets?assigned_to=me&theme_id=${project.data.id}`)
    const searched = await api(agentToken, `/api/tickets/search?q=${name}`)
    const metadata = {
      id: created.data.id, category_name: category.data.name, project_name: projectName,
      stage_name: stageName, assigned_name: owner.data.display_name, priority: 'high', due_at: null, is_major: true,
    }
    for (const response of [listed, searched]) {
      expect(response.status, JSON.stringify(response.body)).toBe(200)
      expect(response.body.data).toEqual([expect.objectContaining(metadata)])
    }
  })

  it('el titular puede responder en su chat y el mensaje queda guardado', async () => {
    const body = `Respuesta del titular ${Date.now()}`
    const res = await sendOutboundReply({
      conversation_id: chatId,
      body,
      sent_by_id: agentId,
      actor_role: 'soporte',
    })
    expect(res.twilio_sid).toMatch(/^SMe2e[0-9]{28}$/)
    expect(res.twilio_status).toBe('queued')
    expect(await countMessages(body)).toBe(1)
  })

  it('un agente ajeno NO puede escribir en el chat de otro', async () => {
    const body = `Intrusión en chat ajeno ${Date.now()}`
    const res = await api(agent2Token, `/api/conversations/${chatId}/messages`, {
      method: 'POST',
      body: { body },
    })
    expect(res.status).toBe(409)
    expect(res.body?.code).toBe('assignment_changed')
    expect(await countMessages(body)).toBe(0)
  })

  it('si el chat cambió de titular mientras redactaba, el mensaje NO se guarda', async () => {
    // Agente A redacta; mientras tanto el admin transfiere el chat a B.
    const draft = `Mensaje de un chat que cambió de manos ${Date.now()}`
    const version = await currentVersion(chatId)
    const transfer = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: { assigned_agent_id: agent2Id, reason: 'control: cambio de titular', expected_version: version },
    })
    expect(transfer.status).toBe(200)

    // A envía su borrador: ya no es el titular.
    const res = await api(agentToken, `/api/conversations/${chatId}/messages`, {
      method: 'POST',
      body: { body: draft },
    })
    expect(res.status).toBe(409)
    expect(res.body?.code).toBe('assignment_changed')
    // Ni guardado ni encolado: no existe el mensaje.
    expect(await countMessages(draft)).toBe(0)

    // Se devuelve el chat al agente A para el resto de la suite.
    const back = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: {
        assigned_agent_id: agentId,
        reason: 'control: devolver el chat',
        expected_version: await currentVersion(chatId),
      },
    })
    expect(back.status).toBe(200)
  })

  it('tomar un chat que no existe responde 404, no «ya tomado»', async () => {
    const res = await api(agentToken, '/api/conversations/00000000-0000-0000-0000-000000000000/take', {
      method: 'POST',
    })
    expect(res.status).toBe(404)
    expect(res.body?.code).toBe('conversation_not_found')
  })

  it('un chat sin titular no acepta mensajes', async () => {
    const body = `Mensaje a la cola ${Date.now()}`
    const res = await api(agentToken, `/api/conversations/${queueChatId}/messages`, {
      method: 'POST',
      body: { body },
    })
    expect(res.status).toBe(409)
    expect(res.body?.code).toBe('conversation_unassigned')
    expect(await countMessages(body)).toBe(0)
  })

  // ----------------------------------------------------------- transferencias

  it('la transferencia exige motivo', async () => {
    const res = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: {
        assigned_agent_id: agent2Id,
        expected_version: await currentVersion(chatId),
      },
    })
    expect(res.status).toBe(400)
  })

  it('la transferencia exige la versión vigente', async () => {
    const res = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: { assigned_agent_id: agent2Id, reason: 'control: sin versión' },
    })
    expect(res.status).toBe(400)
  })

  it('una versión obsoleta se rechaza y no cambia nada', async () => {
    const before = await currentVersion(chatId)
    const res = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: {
        assigned_agent_id: agent2Id,
        reason: 'control: versión obsoleta',
        expected_version: before - 1,
      },
    })
    expect(res.status).toBe(409)
    expect(res.body?.code).toBe('version_conflict')
    expect(await currentVersion(chatId)).toBe(before)
  })

  it('A → B cambia el titular y deja la auditoría completa', async () => {
    const version = await currentVersion(chatId)
    const reason = 'control: A → B'
    const res = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: { assigned_agent_id: agent2Id, reason, expected_version: version },
    })
    expect(res.status).toBe(200)
    expect(res.body?.data?.assigned_agent_id).toBe(agent2Id)

    const { data: rows, error } = await service
      .from('conversation_audit_log')
      .select(
        'actor_id, previous_assignee_id, new_assignee_id, reason, version_before, version_after, created_at',
      )
      .eq('conversation_id', chatId)
      .eq('reason', reason)
      .order('created_at', { ascending: false })
      .limit(1)
    if (error) throw new Error(`conversation_audit_log: ${error.message}`)
    const entry = rows?.[0]
    expect(entry).toBeTruthy()
    expect(entry?.actor_id).toBe(adminId)
    expect(entry?.previous_assignee_id).toBe(agentId)
    expect(entry?.new_assignee_id).toBe(agent2Id)
    expect(entry?.reason).toBe(reason)
    expect(entry?.version_before).toBe(version)
    expect(entry?.version_after).toBe(version + 1)
    expect(entry?.created_at).toBeTruthy()
  })

  it('A → cola deja el chat sin titular y también lo audita', async () => {
    const version = await currentVersion(chatId)
    const reason = 'control: A → cola'
    const res = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: { assigned_agent_id: null, reason, expected_version: version },
    })
    expect(res.status).toBe(200)
    expect(res.body?.data?.assigned_agent_id).toBeNull()

    const { data: rows, error } = await service
      .from('conversation_audit_log')
      .select('actor_id, previous_assignee_id, new_assignee_id, reason')
      .eq('conversation_id', chatId)
      .eq('reason', reason)
      .limit(1)
    if (error) throw new Error(`conversation_audit_log: ${error.message}`)
    expect(rows?.[0]).toMatchObject({
      actor_id: adminId,
      previous_assignee_id: agent2Id,
      new_assignee_id: null,
    })
  })

  it('tras A → B, B puede responder y A pierde el acceso al chat', async () => {
    const version = await currentVersion(chatId)
    const transfer = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: {
        assigned_agent_id: agent2Id,
        reason: 'control: tras la transferencia',
        expected_version: version,
      },
    })
    expect(transfer.status).toBe(200)

    // B responde: es el titular.
    const body = `Respuesta del nuevo titular ${Date.now()}`
    const sent = await sendOutboundReply({
      conversation_id: chatId,
      body,
      sent_by_id: agent2Id,
      actor_role: 'soporte',
    })
    expect(sent.twilio_sid).toMatch(/^SMe2e[0-9]{28}$/)
    expect(await countMessages(body)).toBe(1)

    // A ya no puede ni leer el chat ni escribir en él.
    const read = await api(agentToken, `/api/conversations/${chatId}`)
    expect(read.status).toBe(403)

    const rejected = await api(agentToken, `/api/conversations/${chatId}/messages`, {
      method: 'POST',
      body: { body: `A intenta escribir ${Date.now()}` },
    })
    expect(rejected.status).toBe(409)
  })

  it('dos peticiones con la misma versión → un solo cambio y un solo evento', async () => {
    const version = await currentVersion(chatId)
    const reason = 'control: carrera de transferencias'

    const first = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: { assigned_agent_id: agentId, reason, expected_version: version },
    })
    expect(first.status).toBe(200)

    const second = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: { assigned_agent_id: agent2Id, reason, expected_version: version },
    })
    expect(second.status).toBe(409)
    expect(second.body?.code).toBe('version_conflict')

    const { data: rows, error } = await service
      .from('conversation_audit_log')
      .select('id')
      .eq('conversation_id', chatId)
      .eq('reason', reason)
    if (error) throw new Error(`conversation_audit_log: ${error.message}`)
    expect(rows?.length ?? 0).toBe(1)
  })

  // --------------------------------------------------------------- adjuntos

  it('un agente ajeno no puede LISTAR los adjuntos de un ticket que no es suyo', async () => {
    const res = await api(outsiderToken, `/api/tickets/${ticketId}/attachments`)
    expect(res.status).toBe(403)
    expect(res.body?.code).toBe('forbidden')
  })

  it('un agente ajeno no puede LEER un adjunto', async () => {
    const res = await api(outsiderToken, `/api/tickets/${ticketId}/attachments/${messageId}`)
    expect(res.status).toBe(403)
    expect(res.body?.code).toBe('forbidden')
  })

  it('un agente ajeno no puede BORRAR un adjunto', async () => {
    const res = await api(outsiderToken, `/api/tickets/${ticketId}/attachments/${messageId}`, {
      method: 'DELETE',
    })
    expect(res.status).toBe(403)

    // El adjunto sigue ahí: el rechazo no dejó nada a medias.
    const { data: rows } = await service
      .from('ticket_message_attachments')
      .select('message_id')
      .eq('ticket_id', ticketId)
      .eq('message_id', messageId)
    expect(rows?.length ?? 0).toBe(1)
  })

  it('el titular puede listar y leer el adjunto', async () => {
    const list = await api(agentToken, `/api/tickets/${ticketId}/attachments`)
    expect(list.status).toBe(200)
    expect((list.body?.data ?? []).some((a: any) => a.message_id === messageId)).toBe(true)

    // La lectura entrega los BYTES del archivo, no un JSON con una URL firmada.
    const read = await apiRaw(agentToken, `/api/tickets/${ticketId}/attachments/${messageId}`)
    expect(read.status).toBe(200)
    expect(read.headers.get('content-type')).toContain('text/plain')
    expect(await read.text()).toBe(mediaContent)
  })

  it('el titular puede DESCARGAR el archivo: la API entrega los bytes exactos', async () => {
    const read = await apiRaw(
      agentToken,
      `/api/tickets/${ticketId}/attachments/${messageId}?download=1`,
    )
    expect(read.status).toBe(200)
    expect(read.headers.get('content-disposition')).toContain('attachment')
    expect(read.headers.get('content-disposition')).toContain('evidencia.txt')
    expect(await read.text()).toBe(mediaContent)
  })

  it('el bucket es privado: un autenticado sin la API NO puede leer el objeto', async () => {
    const browser = createClient(SB_URL!, PUBLISHABLE!, { auth: { persistSession: false } })
    const { error } = await browser.storage.from('whatsapp-media').download(mediaPath)
    expect(error).not.toBeNull()
  })

  it('el titular puede DESVINCULAR el adjunto: la fila desaparece, el objeto NO', async () => {
    const res = await api(agentToken, `/api/tickets/${ticketId}/attachments/${messageId}`, {
      method: 'DELETE',
    })
    expect(res.status).toBe(204)

    const { data: rows } = await service
      .from('ticket_message_attachments')
      .select('message_id')
      .eq('ticket_id', ticketId)
      .eq('message_id', messageId)
    expect(rows?.length ?? 0).toBe(0)

    // El objeto sigue ahí: desvincular NO borra el archivo. El borrado físico
    // es otra operación, autorizada y con sus propias condiciones.
    const { error: dlErr } = await service.storage.from('whatsapp-media').download(mediaPath)
    expect(dlErr).toBeNull()
  })

  it('después de transferir, el nuevo titular puede leer y el ajeno sigue sin acceso', async () => {
    // Se rehace el adjunto (el anterior se borró) para repetir la comprobación
    // sobre un estado nuevo.
    const { error: upErr } = await service.storage
      .from('whatsapp-media')
      .upload(mediaPath, mediaContent, { contentType: 'text/plain', upsert: true })
    expect(upErr).toBeNull()

    const { data: message, error: mErr } = await service
      .from('messages')
      .insert({
        conversation_id: chatId,
        direction: 'in',
        body: 'Mensaje con evidencia (tras transferir)',
        media_urls: [mediaPath],
      })
      .select('id')
      .single<{ id: string }>()
    expect(mErr).toBeNull()

    const { error: aErr } = await service.from('ticket_message_attachments').insert({
      ticket_id: ticketId,
      message_id: message!.id,
      attached_by: agentId,
    })
    expect(aErr).toBeNull()

    // El chat pasa a B.
    const transfer = await api(adminToken, `/api/conversations/${chatId}`, {
      method: 'PATCH',
      body: {
        assigned_agent_id: agent2Id,
        reason: 'control: transferir para repetir los adjuntos',
        expected_version: await currentVersion(chatId),
      },
    })
    expect(transfer.status).toBe(200)

    // B es ahora el titular del chat: puede leer el adjunto.
    const read = await apiRaw(agent2Token, `/api/tickets/${ticketId}/attachments/${message!.id}`)
    expect(read.status).toBe(200)

    // El agente ajeno sigue sin acceso, ahora también al chat.
    const outsiderRead = await apiRaw(
      outsiderToken,
      `/api/tickets/${ticketId}/attachments/${message!.id}`,
    )
    expect(outsiderRead.status).toBe(403)
    const outsiderChat = await api(outsiderToken, `/api/conversations/${chatId}`)
    expect(outsiderChat.status).toBe(403)

    // A conserva el acceso al TICKET (es su titular) pero pierde el del CHAT:
    // ese es el acceso que corresponde a la conversación.
    const stillTicket = await apiRaw(
      agentToken,
      `/api/tickets/${ticketId}/attachments/${message!.id}`,
    )
    expect(stillTicket.status).toBe(200)
    const lostChat = await api(agentToken, `/api/conversations/${chatId}`)
    expect(lostChat.status).toBe(403)
  })

  // ------------------------------------------- evidencia aislada POR CHAT

  it('un ticket con evidencia de DOS chats: el titular ve las dos', async () => {
    const list = await api(agentToken, `/api/tickets/${ticketTwo}/attachments`)
    expect(list.status).toBe(200)
    const ids = (list.body?.data ?? []).map((a: any) => a.message_id)
    expect(ids).toContain(messageTwoA)
    expect(ids).toContain(messageTwoB)
  })

  it('quien solo atiende UN chat ve únicamente la evidencia de ese chat', async () => {
    const list = await api(agent2Token, `/api/tickets/${ticketTwo}/attachments`)
    expect(list.status).toBe(200)
    const ids = (list.body?.data ?? []).map((a: any) => a.message_id)
    expect(ids).toContain(messageTwoB)
    expect(ids).not.toContain(messageTwoA)
  })

  it('la vista previa y la descarga del chat ajeno se niegan (403)', async () => {
    const preview = await apiRaw(
      agent2Token,
      `/api/tickets/${ticketTwo}/attachments/${messageTwoA}`,
    )
    expect(preview.status).toBe(403)
    const previewBody = await preview.json()
    expect(previewBody?.code).toBe('forbidden')

    const download = await apiRaw(
      agent2Token,
      `/api/tickets/${ticketTwo}/attachments/${messageTwoA}?download=1`,
    )
    expect(download.status).toBe(403)
  })

  it('la vista previa y la descarga del chat propio entregan los bytes', async () => {
    const preview = await apiRaw(
      agent2Token,
      `/api/tickets/${ticketTwo}/attachments/${messageTwoB}`,
    )
    expect(preview.status).toBe(200)
    expect(preview.headers.get('content-type')).toContain('text/plain')
    expect(preview.headers.get('content-disposition')).toContain('inline')
    expect(await preview.text()).toBe(mediaTwoContent)

    const download = await apiRaw(
      agent2Token,
      `/api/tickets/${ticketTwo}/attachments/${messageTwoB}?download=1`,
    )
    expect(download.status).toBe(200)
    expect(download.headers.get('content-disposition')).toContain('attachment')
    expect(await download.text()).toBe(mediaTwoContent)
  })

  // ------------------------------- el mismo archivo en DOS tickets

  it('el mismo archivo en DOS tickets: al desvincularlo del primero, el segundo sigue abriéndolo', async () => {
    const detach = await api(agentToken, `/api/tickets/${ticketTwo}/attachments/${messageTwoA}`, {
      method: 'DELETE',
    })
    expect(detach.status).toBe(204)

    // El objeto NO se borra al desvincular.
    const { error: dlErr } = await service.storage.from('whatsapp-media').download(pathTwoA)
    expect(dlErr).toBeNull()

    // El segundo ticket sigue abriendo el archivo.
    const still = await apiRaw(
      agentToken,
      `/api/tickets/${ticketOther}/attachments/${messageTwoA}`,
    )
    expect(still.status).toBe(200)
    expect(await still.text()).toBe(mediaTwoContent)

    // Y el mensaje original conserva la ruta.
    const { data: msg } = await service
      .from('messages')
      .select('media_urls')
      .eq('id', messageTwoA)
      .single<{ media_urls: unknown }>()
    expect((msg?.media_urls as string[]) ?? []).toContain(pathTwoA)
  })

  it('la purga se niega mientras quede una referencia viva', async () => {
    const res = await api(
      adminToken,
      `/api/tickets/${ticketTwo}/attachments/${messageTwoA}/purge`,
      { method: 'POST', body: { reason: 'control: purga con referencia viva' } },
    )
    expect(res.status).toBe(409)
    expect(res.body?.code).toBe('attachment_referenced')
  })

  // ------------------------------------------------------ la purga física

  it('la purga exige admin o supervisor', async () => {
    const res = await api(
      agentToken,
      `/api/tickets/${ticketTwo}/attachments/${messagePurge}/purge`,
      { method: 'POST', body: { reason: 'control: purga sin privilegio' } },
    )
    expect(res.status).toBe(403)
    expect(res.body?.code).toBe('forbidden')
  })

  it('la purga se niega mientras la ventana de conservación no ha pasado', async () => {
    const res = await api(
      adminToken,
      `/api/tickets/${ticketTwo}/attachments/${messagePurge}/purge`,
      { method: 'POST', body: { reason: 'control: ventana de conservación' } },
    )
    expect(res.status).toBe(409)
    expect(res.body?.code).toBe('attachment_retention_window')
  })

  it('la purga borra el objeto y deja bitácora cuando la ventana ya pasó', async () => {
    // El mensaje que guarda la ruta es más viejo que la ventana (30 días).
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString()
    const { error: backErr } = await service
      .from('messages')
      .update({ created_at: old })
      .eq('id', messagePurge)
    expect(backErr).toBeNull()

    const res = await api(
      adminToken,
      `/api/tickets/${ticketTwo}/attachments/${messagePurge}/purge`,
      { method: 'POST', body: { reason: 'control: purga autorizada' } },
    )
    expect(res.status).toBe(200)
    expect(res.body?.data?.purged).toBe(true)

    // El objeto ya no está.
    const { error: dlErr } = await service.storage.from('whatsapp-media').download(pathPurge)
    expect(dlErr).not.toBeNull()

    // La bitácora dice quién, qué ticket, qué mensaje, qué ruta, cuándo y por qué.
    const { data: rows, error: logErr } = await service
      .from('attachment_purge_log')
      .select('actor_id, ticket_id, message_id, media_path, reason, created_at')
      .eq('message_id', messagePurge)
      .order('created_at', { ascending: false })
      .limit(1)
    if (logErr) throw new Error(`attachment_purge_log: ${logErr.message}`)
    expect(rows?.[0]).toMatchObject({
      actor_id: adminId,
      ticket_id: ticketTwo,
      message_id: messagePurge,
      media_path: pathPurge,
      reason: 'control: purga autorizada',
    })
    expect(rows?.[0]?.created_at).toBeTruthy()

    // El vínculo desapareció con la purga.
    const { data: links } = await service
      .from('ticket_message_attachments')
      .select('message_id')
      .eq('ticket_id', ticketTwo)
      .eq('message_id', messagePurge)
    expect(links?.length ?? 0).toBe(0)

    // Y la bitácora es append-only: no se puede reescribir.
    const { error: updErr } = await service
      .from('attachment_purge_log')
      .update({ reason: 'reescrito' })
      .eq('message_id', messagePurge)
    expect(updErr).not.toBeNull()
  })

  // --------------------------------- el agente que pierde el acceso

  it('un agente con permiso y titular de su chat descarga el archivo', async () => {
    const res = await apiRaw(tempToken, `/api/tickets/${ticketTemp}/attachments/${messageTemp1}`)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(mediaTwoContent)
  })

  it('al perder el CHAT, la siguiente descarga se vuelve a comprobar y se niega', async () => {
    // El chat pasa a B: el agente temporal conserva `ticket.read`, pero ya no
    // es el titular del chat del que viene la evidencia.
    const transfer = await api(adminToken, `/api/conversations/${chatTemp1}`, {
      method: 'PATCH',
      body: {
        assigned_agent_id: agent2Id,
        reason: 'control: el chat cambió de manos',
        expected_version: await currentVersion(chatTemp1),
      },
    })
    expect(transfer.status).toBe(200)

    const res = await apiRaw(tempToken, `/api/tickets/${ticketTemp}/attachments/${messageTemp1}`)
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body?.code).toBe('forbidden')
  })

  it('al perder TODOS los permisos, la siguiente descarga se niega', async () => {
    // Todavía es titular de su segundo chat: lo que se le quita es el permiso.
    const before = await apiRaw(tempToken, `/api/tickets/${ticketTemp}/attachments/${messageTemp2}`)
    expect(before.status).toBe(200)

    await service.from('role_permissions').delete().eq('role_id', tempRoleId)

    const res = await apiRaw(tempToken, `/api/tickets/${ticketTemp}/attachments/${messageTemp2}`)
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body?.code).toBe('forbidden')
  })
})
