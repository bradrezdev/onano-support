import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// Independent of the HTTP runner: an early successful exit is not acceptance.
export const required = ['anonymous', 'login', 'identity', 'session-renewal', 'permissions', 'suspension',
  'logout', 'recovery-request', 'recovery-mail', 'reset-once', 'credential-rotation']

export function validate(lines) {
  if (lines.length !== required.length || !required.every(id => lines.includes(`PASS ${id}`))) {
    throw new Error('Private acceptance incomplete: expected one PASS per required control')
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  validate(readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(Boolean))
  console.log(`Private identity: ${required.length}/${required.length} required HTTP controls passed`)
}
