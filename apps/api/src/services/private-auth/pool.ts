import { Pool } from 'pg'

// Only the dedicated login, never the migration DSN or the Supabase service key.
export function identityPool(raw: string | undefined, role: 'crm_auth_runtime' | 'crm_auth_operator') {
  if (!raw) throw new Error('Private identity connection is not configured')
  let u: URL
  try { u = new URL(raw) } catch { throw new Error('Invalid dedicated identity connection') }
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || !u.password || u.search || u.hash ||
      !(u.username === role || u.username.startsWith(role+'.'))) throw new Error('Invalid dedicated identity connection')
  return new Pool({ connectionString: raw, ssl: { rejectUnauthorized: true, ca: process.env.CRM_DATABASE_CA_PEM || undefined },
    async onConnect(client) {
      const runtime = role === 'crm_auth_runtime'
      const expected = runtime ? 'crm_credential_writer' : 'crm_enrollment_operator'
      const forbidden = runtime ? 'crm_enrollment_operator' : 'crm_credential_writer'
      // MEMBER is deliberately stricter than INHERIT/USAGE: reject even an
      // indirect NOINHERIT membership that would permit SET ROLE later.
      const {rows} = await client.query<{safe:boolean}>(`select current_user=$1 and not r.rolsuper
        and not r.rolcreaterole and not r.rolcreatedb and not r.rolbypassrls and not r.rolreplication
        and pg_has_role(current_user,$2,'USAGE') and not pg_has_role(current_user,$3,'MEMBER')
        and case when $1='crm_auth_runtime' then
          not has_function_privilege(current_user,'crm_identity.operator_password(uuid,text,text)','EXECUTE')
          and not has_function_privilege(current_user,'crm_identity.prune_expired()','EXECUTE')
          and not has_any_column_privilege(current_user,'crm_identity.users','INSERT')
          and not has_column_privilege(current_user,'crm_identity.users','password_hash','UPDATE')
        else
          not has_any_column_privilege(current_user,'crm_identity.sessions','INSERT,UPDATE')
          and not has_any_column_privilege(current_user,'crm_identity.users','INSERT,UPDATE')
          and not has_column_privilege(current_user,'crm_identity.users','password_hash','SELECT')
          and not has_function_privilege(current_user,'crm_identity.issue_reset(text,text)','EXECUTE')
          and not has_function_privilege(current_user,'crm_identity.consume_reset(text,text)','EXECUTE')
          and not has_function_privilege(current_user,'crm_identity.create_account(text,text,text,text,text)','EXECUTE')
        end
        and not has_schema_privilege(current_user,'public','CREATE')
        and not has_schema_privilege(current_user,'crm_identity','CREATE')
        and not pg_has_role(current_user,'service_role','MEMBER')
        and not pg_has_role(current_user,'postgres','MEMBER')
        and not exists(select from pg_proc f join pg_namespace n on n.oid=f.pronamespace
          where n.nspname='public' and f.prosecdef and has_function_privilege(current_user,f.oid,'EXECUTE'))
        as safe from pg_roles r where r.rolname=current_user`,[role,expected,forbidden])
      if (rows[0]?.safe !== true) throw new Error('Unsafe private identity login privileges')
    },
    max: 4, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, statement_timeout: 5_000 })
}
let pool: Pool | undefined
export function runtimePool() {
  return pool ??= identityPool(process.env.CRM_IDENTITY_DATABASE_URL, 'crm_auth_runtime')
}
