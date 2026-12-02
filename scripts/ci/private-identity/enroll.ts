// Test fixture only: no TTY automation, operator CLI changes or legacy hashes.
import { readFileSync } from 'node:fs'
import { hashPassword } from '../../../apps/api/src/services/private-auth/crypto'
import { identityPool } from '../../../apps/api/src/services/private-auth/pool'

async function enroll() {
  const fixtures = JSON.parse(readFileSync(process.argv[2], 'utf8')) as { id: string; password: string }[]
  const pool = identityPool(process.env.CRM_OPERATOR_DATABASE_URL, 'crm_auth_operator')
  try {
    for (const { id, password } of fixtures) {
      // 'reset', no 'enroll': la rama 'enroll' exige una cuenta de Supabase
      // Auth (lee el correo de ahi) y el corte de identidad la dejo vacia.
      // Desde que la FK de profiles.id apunta a crm_identity.users(id), una
      // cuenta se inscribe creando la IDENTIDAD primero (ver fixture.sql), y
      // al operador le toca poner la clave con la rama 'reset'.
      await pool.query('select crm_identity.operator_password($1,$2,$3)', [id, await hashPassword(password), 'reset'])
    }
  } finally {
    await pool.end()
  }
}

enroll().catch(() => { console.error('Synthetic operator enrollment failed'); process.exitCode = 1 })
