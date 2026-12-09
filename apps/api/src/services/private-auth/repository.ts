import { runtimePool } from './pool'
import { tokenDigest } from './crypto'
import { sessionSeconds } from './policy'

type Identity = { id: string; email: string }
type Credential = Identity & { password_hash: string; version: number }
export type DirectoryEntry = Identity & { created_at: string; last_sign_in_at: string | null }

// Atomic shared budget. A fleet-wide cap is independent of spoofable IP headers;
// it bounds both aggregate hash work and creation of per-account limiter rows.
export async function allow(action: 'login' | 'forgot' | 'reset', key: string) {
  async function take(bucket: string, limit: number, seconds: number) {
    const result = await runtimePool().query<{n:number}>(`
      insert into crm_identity.throttles as t (bucket,n,expires_at)
      values ($1,1,now()+$3*interval '1 second')
      on conflict (bucket) do update set n=case when t.expires_at<=now() then 1 else t.n+1 end,
        expires_at=case when t.expires_at<=now() then excluded.expires_at else t.expires_at end
      where t.n<$2 or t.expires_at<=now() returning n`, [bucket,limit,seconds])
    return result.rowCount === 1
  }
  return await take(action+':global', 90, 60) && await take(action+':'+tokenDigest(key), action === 'forgot' ? 3 : 8, 900)
}
export async function lookup(email: string) {
  const {rows} = await runtimePool().query<Credential>(`
    select u.id,u.email,u.password_hash,u.version from crm_identity.users u
    join crm_identity.active_profiles p on p.id=u.id where lower(u.email)=$1`, [email])
  return rows[0]
}
export async function openSession(id: string, version: number, digest: string) {
  const result = await runtimePool().query(`with eligible as (
    update crm_identity.users u set last_sign_in_at=now() from crm_identity.active_profiles p
    where u.id=p.id and u.id=$1 and u.version=$2 returning u.id,u.version)
    insert into crm_identity.sessions (digest,user_id,version,expires_at)
    select $3,id,version,now()+$4*interval '1 second' from eligible`, [id,version,digest,sessionSeconds])
  return result.rowCount === 1
}
export async function currentIdentity(digest: string) {
  const { rows } = await runtimePool().query<Identity & { expires_at: Date }>(`select u.id,u.email,s.expires_at from crm_identity.sessions s
    join crm_identity.users u on s.user_id=u.id and s.version=u.version
    join crm_identity.active_profiles p on p.id=u.id where s.digest=$1 and s.expires_at>now()`, [digest])
  return rows[0] ?? null
}
export async function renewSession(digest: string) {
  try {
    const { rows } = await runtimePool().query<{ expires_at: Date | null }>(
      'select crm_identity.renew_session($1) as expires_at', [digest])
    return rows[0]?.expires_at ?? null
  } catch (error) {
    // This migration is additive and may not have reached the running DB yet.
    // Keep valid sessions working under the old expiry rather than granting
    // a new one or turning all authenticated requests into 500s.
    if ((error as { code?: string }).code !== '42883') throw error
    return undefined
  }
}
export async function closeSession(digest: string) {
  await runtimePool().query('delete from crm_identity.sessions where digest=$1', [digest])
}
export async function startReset(email: string, digest: string) {
  const {rows} = await runtimePool().query<{email:string|null}>(
    'select crm_identity.issue_reset($1,$2) as email', [email,digest])
  return rows[0]?.email
}
export async function canReset(digest: string) {
  const {rowCount} = await runtimePool().query(`select 1 from crm_identity.users u join crm_identity.active_profiles p using(id)
    where reset_digest=$1 and reset_expires_at>now()`, [digest])
  return rowCount === 1
}
export async function finishReset(digest: string, hash: string) {
  // PostgreSQL rechecks the WHERE after taking the row lock; the update trigger
  // clears the token and advances the credential version in this same write.
  const {rows} = await runtimePool().query<{changed:boolean}>('select crm_identity.consume_reset($1,$2) as changed', [digest,hash])
  return rows[0]?.changed === true
}
export async function directory(id?: string) {
  const {rows} = await runtimePool().query<DirectoryEntry>('select id,email,created_at,last_sign_in_at from crm_identity.users'+(id ? ' where id=$1' : ''),id ? [id] : [])
  return rows
}
export async function provision(sessionDigest: string, email: string, phc: string, name: string, role: string) {
  const {rows} = await runtimePool().query<{id:string}>('select crm_identity.create_account($1,$2,$3,$4,$5) as id',[sessionDigest,email,phc,name,role])
  return rows[0].id
}
