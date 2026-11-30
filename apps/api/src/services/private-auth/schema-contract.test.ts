import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
const schema = readFileSync(resolve(process.cwd(),'../../supabase/migrations/20261129005526_private_crm_sessions.sql'),'utf8')
it('removes unrestricted original enrollment/rotation grants and binds new accounts to a session',()=>{
  expect(schema).toMatch(/revoke insert\s*\(id,\s*email,\s*password_hash\),\s*update\s*\(password_hash\)/i)
  expect(schema).toContain('crm_identity.consume_reset(')
  expect(schema).toContain('s.digest=p_session_digest')
})
it('bounds maintenance batches and grants the operator only a private entrypoint',()=>{
  expect(schema).toContain('crm_identity.prune_expired()')
  expect(schema.match(/limit 500/gi)?.length).toBeGreaterThanOrEqual(2)
  expect(schema).toMatch(/grant execute on function crm_identity.prune_expired\(\) to crm_enrollment_operator/i)
})
