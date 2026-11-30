// Run manually from a trusted terminal. Never accepts a password, email or
// DSN on the command line, loads dotenv, or outputs database error details.
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { hashPassword, passwordProblem } from '../src/services/private-auth/crypto'
import { identityPool } from '../src/services/private-auth/pool'

async function main() {
  const [action,id,...extra] = process.argv.slice(2)
  if (action === 'prune' && !id && !extra.length) {
    const pool = identityPool(process.env.CRM_OPERATOR_DATABASE_URL,'crm_auth_operator')
    try {
      const {rows} = await pool.query<{count:number}>('select crm_identity.prune_expired() as count')
      console.log('Expired rows removed:',rows[0].count)
    } catch { throw new Error('Maintenance rejected or database unavailable') }
    finally { await pool.end() }
    return
  }
  if (extra.length || !['enroll','reset'].includes(action) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id ?? '') ||
      !process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error('Usage: private-identity <enroll|reset> <profile UUID>, in a trusted TTY')
  }
  const pool = identityPool(process.env.CRM_OPERATOR_DATABASE_URL,'crm_auth_operator')
  const sink = new Writable({write(_data,_enc,done){done()}})
  const rl = createInterface({input:process.stdin, output:sink,terminal:true,historySize:0})
  const abort = new AbortController()
  rl.on('SIGINT',()=>{abort.abort();rl.close()})
  try {
    process.stderr.write('New private CRM password (hidden): ')
    const password = await rl.question('',{signal:abort.signal})
    const problem = passwordProblem(password)
    if (problem) throw new Error(problem)
    process.stderr.write('\nRepeat password (hidden): ')
    const repeat = await rl.question('',{signal:abort.signal})
    if (password !== repeat) throw new Error('Passwords do not match')
    const encoded = await hashPassword(password)
    try {
      await pool.query('select crm_identity.operator_password($1,$2,$3)',[id,encoded,action])
    } catch { throw new Error('Operation rejected or database unavailable; no retry performed') }
    process.stderr.write('\nPrivate password updated. Legacy Auth was not changed.\n')
  } finally { rl.close(); await pool.end() }
}
main().catch(error => { console.error('\n'+(error instanceof Error ? error.message : 'Operation failed')); process.exitCode=1 })
