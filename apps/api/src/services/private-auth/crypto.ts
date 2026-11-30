import { createHash, randomBytes } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'
import { passwordPolicyProblem, type PasswordProblem } from './password-policy'

// La regla vive en `password-policy.ts` (puro, sin dependencias) porque la
// SPA consulta la MISMA función: dos copias de la regla divergen, y ya
// divergieron. Aquí solo se traduce el problema a un mensaje.
const MESSAGES: Record<PasswordProblem, string> = {
  too_short: 'Password must be 10–50 characters',
  too_long: 'Password must be 10–50 characters',
  missing_uppercase: 'Password must contain an uppercase letter',
  missing_lowercase: 'Password must contain a lowercase letter',
  missing_digit: 'Password must contain a digit',
  missing_symbol: 'Password must contain a symbol',
}

/** El mensaje del problema, en inglés (API y CLI del operador). */
export function passwordProblem(password: string): string | null {
  const problem = passwordPolicyProblem(password)
  return problem ? MESSAGES[problem] : null
}
export const passwordAllowed = (password: string) => passwordPolicyProblem(password) === null
export const newToken = () => randomBytes(32).toString('base64url')
export const validToken = (value: string) => /^[\w-]{43}$/.test(value)
export const tokenDigest = (value: string) => createHash('sha256').update(value).digest('hex')
const phc = /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/
export const dummyHash = '$argon2id$v=19$m=65536,t=3,p=1$' + 'A'.repeat(22) + '$' + 'A'.repeat(43)

// Bound native memory per process independently of database-backed throttling.
let active = 0
export class HashBusy extends Error {}
async function bounded<T>(operation: () => Promise<T>) {
  if (active >= 2) throw new HashBusy()
  active++
  try { return await operation() } finally { active-- }
}
export function hashPassword(password: string) {
  const problem = passwordProblem(password)
  if (problem) throw new Error(problem)
  return bounded(() => hash(password, { algorithm: 2, version: 1, // native binding: Argon2id, v19
    memoryCost: 65536, timeCost: 3, parallelism: 1, outputLen: 32, salt: randomBytes(16) }))
}
export async function verifyPassword(encoded: string, password: string) {
  return phc.test(encoded) && bounded(() => verify(encoded, password))
}
