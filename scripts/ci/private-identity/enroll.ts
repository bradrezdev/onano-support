// Test fixture only: no TTY automation, operator CLI changes or legacy hashes.
import { readFileSync } from 'node:fs'
import { hashPassword } from '../../../apps/api/src/services/private-auth/crypto'
import { identityPool } from '../../../apps/api/src/services/private-auth/pool'

async function enroll() {
  const fixtures = JSON.parse(readFileSync(process.argv[2], 'utf8')) as { id: string; password: string }[]
  const pool = identityPool(process.env.CRM_OPERATOR_DATABASE_URL, 'crm_auth_operator')
  try {
    for (const { id, password } of fixtures) {
      await pool.query('select crm_identity.operator_password($1,$2,$3)', [id, await hashPassword(password), 'enroll'])
    }
  } finally {
    await pool.end()
  }
}

enroll().catch(() => { console.error('Synthetic operator enrollment failed'); process.exitCode = 1 })
