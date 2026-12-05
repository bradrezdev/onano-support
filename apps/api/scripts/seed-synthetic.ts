/**
 * Siembra datos SINTÉTICOS en la instancia efímera: dos cuentas (una
 * administradora y una agente sin permisos administrativos), un cliente, una
 * categoría, un proyecto con dos fases y un ticket con su conversación.
 *
 * Todo es desechable y lleva el prefijo `e2e.`: nada de esto puede confundirse
 * con datos reales, y la base efímera desaparece con el runner.
 *
 * Las cuentas se crean en `crm_identity.users` (identidad propia del CRM) con
 * su perfil en `public.profiles`. La escritura va por una conexión directa a
 * Postgres: `crm_identity` no está expuesta en la API de datos de Supabase, y
 * esa es justamente la garantía que el esquema debe conservar.
 *
 * Idempotente: si la cuenta ya existe, se reutiliza. Volver a correrlo no
 * debe fallar ni duplicar.
 *
 *   cd apps/api && pnpm tsx scripts/seed-synthetic.ts
 */
import 'dotenv/config'
import { Client } from 'pg'
import { createSupabaseAdminClient } from '../src/lib/supabase/admin'
import { hashPassword } from '../src/services/private-auth/crypto'
import { requireLocalTarget } from '../src/lib/local-target'

const PASSWORD = 'E2E-sintetico-9931'
const ADMIN_EMAIL = 'e2e.admin@example.test'
const AGENT_EMAIL = 'e2e.agent@example.test'
const AGENT2_EMAIL = 'e2e.agent2@example.test'
const OUTSIDER_EMAIL = 'e2e.outsider@example.test'

/**
 * TLS: el Postgres local NO lo soporta y rechaza la conexión si se le pide.
 * El alojado sí lo exige. El destino decide.
 */
function sslFor(url: string): false | { rejectUnauthorized: boolean } {
  const host = (() => {
    try {
      return new URL(url).hostname
    } catch {
      return ''
    }
  })()
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
    return false
  }
  return { rejectUnauthorized: false }
}

async function db(): Promise<Client> {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('Falta DATABASE_URL')
  // La siembra crea CUENTAS con contraseña conocida en la base de destino.
  // Contra el proyecto de la nube eso es una cuenta real con una clave
  // públicamente conocida: solo puede correr contra una instancia desechable.
  requireLocalTarget('DATABASE_URL', url)
  const client = new Client({ connectionString: url, ssl: sslFor(url) })
  await client.connect()
  return client
}

/**
 * Crea la cuenta privada y su perfil, o reutiliza la que ya existe.
 *
 * El perfil se referencia a sí mismo en `created_by`: la primera cuenta no
 * puede tener un creador anterior a ella.
 */
async function ensureUser(
  email: string,
  displayName: string,
  roleKey: string,
): Promise<string> {
  const client = await db()
  try {
    const phc = await hashPassword(PASSWORD)
    const { rows } = await client.query<{ id: string }>(
      `insert into crm_identity.users (id,email,password_hash)
       values (gen_random_uuid(), $1, $2)
       on conflict (lower(email)) do update set password_hash = excluded.password_hash
       returning id`,
      [email, phc],
    )
    const id = rows[0]!.id
    await client.query(
      `insert into public.profiles (id,display_name,role,role_key,created_by)
       values ($1,$2,$3,$3,$1)
       on conflict (id) do update set display_name = excluded.display_name,
         role_key = excluded.role_key, role = excluded.role`,
      [id, displayName, roleKey],
    )
    return id
  } finally {
    await client.end()
  }
}

async function main() {
  const admin = createSupabaseAdminClient()

  const adminId = await ensureUser(ADMIN_EMAIL, 'E2E Administrador', 'admin')
  const agentId = await ensureUser(AGENT_EMAIL, 'E2E Agente', 'soporte')
  // Un segundo agente: hace falta para probar la toma simultánea del mismo
  // chat y el aislamiento entre agentes.
  const agent2Id = await ensureUser(AGENT2_EMAIL, 'E2E Agente Dos', 'soporte')
  await ensureUser(OUTSIDER_EMAIL, 'E2E Agente Ajeno', 'soporte')

  // Un rol PERSONALIZADO (no del sistema). La página de colores de rol dice
  // explícitamente que un rol propio solo alcanza `roles.color`, y esa
  // diferencia solo existe si hay un rol que no sea del sistema.
  const { data: existingCustom } = await admin
    .from('roles')
    .select('id')
    .eq('key', 'e2e_auditor')
    .maybeSingle<{ id: string }>()
  if (!existingCustom) {
    const { error } = await admin.from('roles').insert({
      key: 'e2e_auditor',
      name: 'e2e.Auditor',
      description: 'Rol sintético para verificar la página de colores',
      color: '#64748b',
      is_system: false,
      created_by: adminId,
    })
    if (error) throw new Error(`roles: ${error.message}`)
  }

  // Categoría
  const { data: existingCat } = await admin
    .from('categories')
    .select('id')
    .eq('name', 'e2e.Soporte general')
    .maybeSingle<{ id: string }>()
  let categoryId = existingCat?.id
  if (!categoryId) {
    const { data, error } = await admin
      .from('categories')
      .insert({ name: 'e2e.Soporte general', created_by: adminId })
      .select('id')
      .single<{ id: string }>()
    if (error) throw new Error(`categories: ${error.message}`)
    categoryId = data.id
  }

  // Cliente
  const phone = '+525550000001'
  const { data: existingContact } = await admin
    .from('contacts')
    .select('id')
    .eq('whatsapp_number', phone)
    .maybeSingle<{ id: string }>()
  let contactId = existingContact?.id
  if (!contactId) {
    const { data, error } = await admin
      .from('contacts')
      .insert({ whatsapp_number: phone, name: 'e2e.Cliente Sintético', country: 'MX' })
      .select('id')
      .single<{ id: string }>()
    if (error) throw new Error(`contacts: ${error.message}`)
    contactId = data.id
  }

  // Proyecto (theme) y fases (flows)
  const { data: existingTheme } = await admin
    .from('themes')
    .select('id')
    .eq('name', 'e2e.Proyecto')
    .maybeSingle<{ id: string }>()
  let themeId = existingTheme?.id
  if (!themeId) {
    const { data, error } = await admin
      .from('themes')
      .insert({ name: 'e2e.Proyecto', description: 'Proyecto sintético', created_by: adminId })
      .select('id')
      .single<{ id: string }>()
    if (error) throw new Error(`themes: ${error.message}`)
    themeId = data.id
  }

  const { data: existingFlow } = await admin
    .from('flows')
    .select('id')
    .eq('theme_id', themeId)
    .eq('name', 'e2e.Fase 1')
    .maybeSingle<{ id: string }>()
  let flowId = existingFlow?.id
  if (!flowId) {
    const { data, error } = await admin
      .from('flows')
      .insert({ theme_id: themeId, name: 'e2e.Fase 1', position: 0 })
      .select('id')
      .single<{ id: string }>()
    if (error) throw new Error(`flows: ${error.message}`)
    flowId = data.id
  }
  const { data: secondFlow } = await admin
    .from('flows')
    .select('id')
    .eq('theme_id', themeId)
    .eq('name', 'e2e.Fase 2')
    .maybeSingle<{ id: string }>()
  if (!secondFlow) {
    const { error } = await admin
      .from('flows')
      .insert({ theme_id: themeId, name: 'e2e.Fase 2', position: 1, is_terminal: true })
    if (error) throw new Error(`flows(2): ${error.message}`)
  }

  // Ticket
  const { data: existingTicket } = await admin
    .from('tickets')
    .select('id')
    .eq('name', 'e2e.Ticket de verificación')
    .maybeSingle<{ id: string }>()
  let ticketId = existingTicket?.id
  if (!ticketId) {
    const { data, error } = await admin
      .from('tickets')
      .insert({
        contact_id: contactId,
        category_id: categoryId,
        theme_id: themeId,
        flow_id: flowId,
        assigned_to: agentId,
        name: 'e2e.Ticket de verificación',
        description: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Ticket sintético.' }] },
          ],
        },
        description_plain: 'Ticket sintético.',
        created_by: adminId,
      })
      .select('id')
      .single<{ id: string }>()
    if (error) throw new Error(`tickets: ${error.message}`)
    ticketId = data.id
  }

  // Conversación con un mensaje, para que la bandeja no esté vacía
  const { data: existingConv } = await admin
    .from('conversations')
    .select('id')
    .eq('contact_id', contactId)
    .maybeSingle<{ id: string }>()
  let conversationId = existingConv?.id
  if (!conversationId) {
    const { data, error } = await admin
      .from('conversations')
      .insert({
        contact_id: contactId,
        assigned_agent_id: agentId,
        status: 'open',
        last_message_at: new Date().toISOString(),
        last_message_preview: 'Mensaje sintético de entrada',
        unread_count: 1,
      })
      .select('id')
      .single<{ id: string }>()
    if (error) throw new Error(`conversations: ${error.message}`)
    conversationId = data.id
  }

  const { data: existingMsg } = await admin
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .maybeSingle<{ id: string }>()
  if (!existingMsg) {
    const { error } = await admin.from('messages').insert({
      conversation_id: conversationId,
      direction: 'in',
      body: 'Mensaje sintético de entrada',
    })
    if (error) throw new Error(`messages: ${error.message}`)
  }

  // Las credenciales sintéticas se publican para los pasos siguientes. No hay
  // ningún secreto aquí: son valores fijos de una base efímera.
  const out = {
    E2E_EMAIL: ADMIN_EMAIL,
    E2E_ADMIN_EMAIL: ADMIN_EMAIL,
    E2E_AGENT_EMAIL: AGENT_EMAIL,
    E2E_AGENT2_EMAIL: AGENT2_EMAIL,
    E2E_PASSWORD: PASSWORD,
    E2E_TICKET_ID: ticketId,
  }
  if (process.env.GITHUB_ENV) {
    const { appendFileSync } = await import('node:fs')
    for (const [k, v] of Object.entries(out)) {
      appendFileSync(process.env.GITHUB_ENV, `${k}=${v}\n`)
    }
  }
  console.log('Datos sintéticos listos:')
  console.log(`  admin=${ADMIN_EMAIL} agent=${AGENT_EMAIL}`)
  console.log(`  ticket=${ticketId} contact=${contactId} category=${categoryId}`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
})
