import { describe, expect, it, vi } from 'vitest'
import { identityPool } from './pool'
describe('activation guardrails', () => {
  it('rejects an admin URL or TLS override without revealing credentials',()=>{
    for(const s of ['postgresql://postgres:secret@db.example.test/x','postgresql://crm_auth_runtime:secret@db.example.test/x?sslmode=disable']){
      expect(()=>identityPool(s,'crm_auth_runtime')).toThrow(/^Invalid dedicated identity connection$/)
    }
  })
  it('applies the opposite membership boundary and blocks session minting for the operator',async()=>{
    const pool=identityPool('postgresql://crm_auth_operator:synthetic@db.example.test/x','crm_auth_operator')
    const client={query:vi.fn().mockResolvedValue({rows:[{safe:true}]})}
    try {
      await pool.options.onConnect!(client as never)
      expect(client.query.mock.calls[0][1]).toEqual(['crm_auth_operator','crm_enrollment_operator','crm_credential_writer'])
      expect(client.query.mock.calls[0][0]).toContain("has_any_column_privilege(current_user,'crm_identity.sessions','INSERT,UPDATE')")
    } finally {await pool.end()}
  })
  it('rejects effective privileges inherited from PUBLIC at connection setup',async()=>{
    const pool=identityPool('postgresql://crm_auth_runtime:synthetic@db.example.test/x','crm_auth_runtime')
    try {
      const guard=pool.options.onConnect!
      const client={query:vi.fn().mockResolvedValue({rows:[{safe:false}]})}
      await expect(guard(client as never)).rejects.toThrow('Unsafe private identity login privileges')
      expect(client.query.mock.calls[0][0]).toContain('has_schema_privilege')
      expect(client.query.mock.calls[0][0]).toContain('has_function_privilege')
      expect(client.query.mock.calls[0][0]).toContain("pg_has_role(current_user,$2,'USAGE')")
      expect(client.query.mock.calls[0][0]).toContain("pg_has_role(current_user,$3,'MEMBER')")
      expect(client.query.mock.calls[0][0]).toContain('crm_identity.operator_password(uuid,text,text)')
      expect(client.query.mock.calls[0][0]).toContain('crm_identity.sessions')
      expect(client.query.mock.calls[0][0]).toContain('crm_identity.issue_reset(text,text)')
      expect(client.query.mock.calls[0][1]).toEqual(['crm_auth_runtime','crm_credential_writer','crm_enrollment_operator'])
    } finally { await pool.end() }
  })
})
