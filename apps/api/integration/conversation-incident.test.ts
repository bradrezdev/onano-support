import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import 'dotenv/config'
import { Client } from 'pg'
import { randomUUID } from 'node:crypto'

/**
 * Panel de detalle · apertura de incidencias — control de base REAL.
 *
 * La garantía que se comprueba aquí es la que ninguna prueba de unidades
 * puede comprobar: que el ticket, su bitácora y el vínculo con la
 * conversación se escriben en la MISMA transacción, y que un reintento no
 * abre una segunda incidencia para el mismo problema.
 *
 * Controles:
 *   A · ¿La función deja el ticket, su bitácora y el vínculo?
 *   B · ¿Un reintento con el MISMO id devuelve el mismo ticket (sin duplicar
 *       ticket, bitácora ni vínculo)?
 *   C · ¿Un id que pertenece a otra conversación se rechaza en vez de
 *       vincular el ticket de otro?
 *   D · ¿Si el vínculo falla, el ticket NO queda? (la escritura anterior se
 *       revierte con ella)
 *
 * Datos SINTÉTICOS: se crean aquí y se borran al terminar.
 */

const DATABASE_URL = process.env.DATABASE_URL
const required = process.env.E2E_CONTROLS_REQUIRED === '1'

if (!DATABASE_URL && required) {
  console.warn(
    '[panel] Controles obligatorios sin base de datos: la suite FALLA en vez de omitirse.',
  )
}

const suite = DATABASE_URL ? describe : required ? describe : describe.skip

/** El SQLSTATE de la función para un id que pertenece a otra conversación. */
const SQLSTATE_CONFLICT = 'C0014'

suite('Panel de detalle · apertura de incidencias (base real)', () => {
  let client: Client
  let actorId = ''
  let categoryId = ''
  let contactId = ''
  let conversationId = ''
  let otherConversationId = ''

  beforeAll(async () => {
    client = new Client({ connectionString: DATABASE_URL!, ssl: false })
    await client.connect()

    // Un perfil sintético ya sembrado hace de actor: `profiles.id` apunta a
    // `auth.users`, así que el test no inventa identidades.
    const { rows } = await client.query(
      `select id from public.profiles
        where deleted_at is null and suspended_at is null
        order by created_at limit 1`,
    )
    if (rows.length === 0) {
      throw new Error('No hay perfiles sintéticos: ejecuta el seed antes de la suite.')
    }
    actorId = rows[0].id as string

    categoryId = randomUUID()
    await client.query(
      `insert into public.categories (id, name, created_by) values ($1, $2, $3)`,
      [categoryId, `sintetica-${categoryId.slice(0, 8)}`, actorId],
    )

    contactId = randomUUID()
    await client.query(
      `insert into public.contacts (id, whatsapp_number, name) values ($1, $2, $3)`,
      [contactId, `+52155${categoryId.slice(0, 8)}`, 'Cliente sintético'],
    )

    conversationId = randomUUID()
    otherConversationId = randomUUID()
    await client.query(
      `insert into public.conversations (id, contact_id, channel) values ($1, $2, 'whatsapp'), ($3, $2, 'synthetic-secondary-channel')`,
      [conversationId, contactId, otherConversationId],
    )
  })

  afterAll(async () => {
    // Los tickets se van primero: `tickets.contact_id` es RESTRICT y el
    // cliente no se puede borrar con un ticket encima.
    await client.query(
      `delete from public.tickets where id in (
         select ticket_id from public.conversation_tickets
          where conversation_id = any($1::uuid[])
       )`,
      [[conversationId, otherConversationId]],
    )
    await client.query(`delete from public.conversations where id = any($1::uuid[])`, [
      [conversationId, otherConversationId],
    ])
    await client.query(`delete from public.contacts where id = $1`, [contactId])
    await client.query(`delete from public.categories where id = $1`, [categoryId])
    await client.end()
  })

  async function callFunction(ticketId: string, conversation = conversationId) {
    return client.query(
      `select * from public.create_conversation_incident(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::jsonb, $7::text
       )`,
      [
        conversation,
        actorId,
        ticketId,
        categoryId,
        'Pedido sin guía de rastreo',
        JSON.stringify({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'La guía nunca llegó.' }] }],
        }),
        'La guía nunca llegó.',
      ],
    )
  }

  it('A · deja el ticket, su bitácora y el vínculo con la conversación', async () => {
    const ticketId = randomUUID()

    const res = await callFunction(ticketId)
    expect(res.rows).toHaveLength(1)
    expect(res.rows[0].id).toBe(ticketId)

    const ticket = await client.query(`select * from public.tickets where id = $1`, [ticketId])
    expect(ticket.rows).toHaveLength(1)
    expect(ticket.rows[0].contact_id).toBe(contactId)
    expect(ticket.rows[0].category_id).toBe(categoryId)
    expect(ticket.rows[0].created_by).toBe(actorId)
    expect(ticket.rows[0].status).toBe('open')

    const history = await client.query(
      `select * from public.ticket_history where ticket_id = $1 and action = 'created'`,
      [ticketId],
    )
    expect(history.rows).toHaveLength(1)
    expect(history.rows[0].actor_id).toBe(actorId)

    const link = await client.query(
      `select * from public.conversation_tickets where conversation_id = $1 and ticket_id = $2`,
      [conversationId, ticketId],
    )
    expect(link.rows).toHaveLength(1)
    expect(link.rows[0].linked_by).toBe(actorId)
  })

  it('B · un reintento con el mismo id devuelve el MISMO ticket, sin duplicar', async () => {
    const ticketId = randomUUID()

    await callFunction(ticketId)
    const second = await callFunction(ticketId)

    expect(second.rows[0].id).toBe(ticketId)

    const tickets = await client.query(`select id from public.tickets where id = $1`, [ticketId])
    expect(tickets.rows).toHaveLength(1)

    const history = await client.query(
      `select id from public.ticket_history where ticket_id = $1 and action = 'created'`,
      [ticketId],
    )
    expect(history.rows).toHaveLength(1)

    const links = await client.query(
      `select ticket_id from public.conversation_tickets where ticket_id = $1`,
      [ticketId],
    )
    expect(links.rows).toHaveLength(1)
  })

  it('C · un id que pertenece a otra conversación se rechaza', async () => {
    const ticketId = randomUUID()
    await callFunction(ticketId, otherConversationId)

    // El mismo id, pero en OTRA conversación: no se vincula el ticket ajeno.
    let code = ''
    try {
      await callFunction(ticketId, conversationId)
    } catch (err) {
      code = (err as { code?: string }).code ?? ''
    }
    expect(code).toBe(SQLSTATE_CONFLICT)

    const links = await client.query(
      `select conversation_id from public.conversation_tickets where ticket_id = $1`,
      [ticketId],
    )
    expect(links.rows).toHaveLength(1)
    expect(links.rows[0].conversation_id).toBe(otherConversationId)
  })

  it('D · si el vínculo falla, el ticket NO queda: la transacción se revierte', async () => {
    const ticketId = randomUUID()

    await client.query(`
      create or replace function public.test_reject_conversation_link()
      returns trigger language plpgsql as $$
      begin
        raise exception 'link rejected by the test';
      end;
      $$;
    `)
    await client.query(`
      create trigger test_reject_conversation_link_trg
        before insert on public.conversation_tickets
        for each row execute function public.test_reject_conversation_link();
    `)

    try {
      let failed = false
      try {
        await callFunction(ticketId)
      } catch {
        failed = true
      }
      expect(failed).toBe(true)

      // El ticket se insertó ANTES del vínculo: si la transacción no se
      // revirtiera, quedaría un ticket huérfano y un reintento abriría una
      // segunda incidencia para el mismo problema.
      const tickets = await client.query(`select id from public.tickets where id = $1`, [ticketId])
      expect(tickets.rows).toHaveLength(0)

      const history = await client.query(
        `select id from public.ticket_history where ticket_id = $1`,
        [ticketId],
      )
      expect(history.rows).toHaveLength(0)
    } finally {
      await client.query(
        `drop trigger if exists test_reject_conversation_link_trg on public.conversation_tickets`,
      )
      await client.query(`drop function if exists public.test_reject_conversation_link()`)
    }
  })
})
