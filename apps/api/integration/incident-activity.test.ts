import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { describe, expect, it } from 'vitest'
import { requireLocalTarget } from '@/lib/local-target'

const url = process.env.DATABASE_URL
const required = process.env.E2E_CONTROLS_REQUIRED === '1'
const suite = url || required ? describe : describe.skip
const fakeVerifier = '$argon2id$v=19$m=65536,t=3,p=1$' + 'A'.repeat(22) + '$' + 'A'.repeat(43)
const doc = { type: 'doc', content: [] }

suite('Incidencias · filtro de actividad en PostgreSQL', () => {
  it('aísla equipos y autores, aplica el límite después del filtro y no concede acceso directo', async () => {
    if (!url) throw new Error('DATABASE_URL obligatorio para verificar el alcance de la actividad')
    requireLocalTarget('DATABASE_URL', url)
    const client = new Client({ connectionString: url })
    await client.connect()
    await client.query('begin')
    try {
      async function profile(role: string) {
        const id = randomUUID()
        await client.query('insert into crm_identity.users (id,email,password_hash) values ($1,$2,$3)', [
          id, `${id}@example.test`, fakeVerifier,
        ])
        await client.query('insert into public.profiles (id,role,role_key,display_name) values ($1,$2,$2,$2)', [id, role])
        return id
      }

      const admin = await profile('admin')
      const supervisorA = await profile('supervisor')
      const supervisorB = await profile('supervisor')
      const agentA = await profile('soporte')
      const agentB = await profile('soporte')
      const unassignedAgent = await profile('soporte')
      const { rows: [category] } = await client.query('select id from public.categories limit 1')
      const contact = randomUUID()
      await client.query('insert into public.contacts (id,whatsapp_number) values ($1,$2)', [contact, `+1${Date.now()}`])
      async function ticket(assignee: string) {
        const id = randomUUID()
        await client.query(
          'insert into public.tickets (id,contact_id,category_id,name,description,description_plain,assigned_to,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, contact, category.id, 'Actividad sintética', doc, 'Caso sintético', assignee, admin],
        )
        return id
      }
      const own = await ticket(agentA)
      const other = await ticket(agentB)
      const withoutTeam = await ticket(unassignedAgent)

      async function reply(ticketId: string, author: string, role: string) {
        await client.query(
          'insert into public.ticket_messages (ticket_id,author_id,body,body_plain,role_at_send,fade_step) values ($1,$2,$3,$4,$5,0)',
          [ticketId, author, doc, 'Contenido interno', role],
        )
      }
      await reply(own, supervisorA, 'supervisor')
      await reply(own, supervisorB, 'supervisor')
      await reply(own, agentA, 'soporte')
      await reply(other, supervisorB, 'supervisor')

      await client.query(
        "insert into public.ticket_history (ticket_id,actor_id,action,created_at) values ($1,$2,'updated',now() - interval '1 second'),($3,$2,'updated',now() - interval '1 second'),($1,$2,'closed',now() - interval '15 days')",
        [own, admin, withoutTeam],
      )
      // Many newer, invisible entries cannot starve A's older eligible ones.
      await client.query(
        "insert into public.ticket_history (ticket_id,actor_id,action) select $1,$2,'closed' from generate_series(1,20)",
        [other, admin],
      )

      const getEvents = async (actor: string) =>
        (await client.query('select * from public.recent_incident_activity($1)', [actor])).rows
      const assign = (actor: string, support: string, supervisor: string | null) =>
        client.query('select public.set_support_supervisor($1,$2,$3)', [actor, support, supervisor])
      expect(await getEvents(supervisorA)).toEqual([])
      await client.query('savepoint invalid_actor')
      await expect(assign(supervisorA, agentA, supervisorA)).rejects.toMatchObject({ code: '42501' })
      await client.query('rollback to invalid_actor')
      await client.query('savepoint invalid_supervisor')
      await expect(assign(admin, agentA, admin)).rejects.toMatchObject({ code: 'C0032' })
      await client.query('rollback to invalid_supervisor')

      await assign(admin, agentA, supervisorA)
      await assign(admin, agentB, supervisorB)
      const agentEvents = await getEvents(agentA)
      expect(agentEvents.map(({ action, actor_name, ticket_id }) => [action, actor_name, ticket_id]))
        .toEqual([['replied', 'supervisor', own], ['updated', 'admin', own]])
      expect((await getEvents(supervisorA)).map(({ ticket_id }) => ticket_id)).toEqual(Array(4).fill(own))
      expect((await getEvents(supervisorB)).every(({ ticket_id }) => ticket_id === other)).toBe(true)
      expect((await getEvents(unassignedAgent)).map(({ ticket_id }) => ticket_id)).toEqual([withoutTeam])
      expect(await getEvents(admin)).toHaveLength(12)

      // A reassignment removes old scope immediately without copying historical content.
      await assign(admin, agentA, supervisorB)
      expect(await getEvents(supervisorA)).toEqual([])
      const fromB = await getEvents(agentA)
      expect(fromB).toHaveLength(2)
      expect(fromB.find(({ action }) => action === 'replied')?.id)
        .not.toBe(agentEvents.find(({ action }) => action === 'replied')?.id)
      await client.query("update public.profiles set role = 'admin', role_key = 'admin' where id = $1", [supervisorB])
      await client.query("update public.profiles set role = 'supervisor', role_key = 'supervisor' where id = $1", [supervisorB])
      expect(await getEvents(supervisorB)).toEqual([])
      await assign(admin, agentA, null)
      expect((await getEvents(agentA)).map(({ action }) => action)).toEqual(['updated'])

      await client.query('savepoint anonymous')
      await client.query('set local role anon')
      await expect(getEvents(admin)).rejects.toMatchObject({ code: '42501' })
      await client.query('rollback to anonymous')
      await client.query('set local role service_role')
      expect((await getEvents(agentA)).map(({ action }) => action)).toEqual(['updated'])
    } finally {
      await client.query('rollback')
      await client.end()
    }
  })
})
