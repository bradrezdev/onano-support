import { createHash, randomBytes } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'

// 10–50 characters with at least one uppercase, one lowercase, one digit and
// one symbol. Symbols exclude whitespace so a trailing space never counts.
export function passwordProblem(password: string): string | null {
  const length = [...password].length
  if (length < 10 || length > 50) return 'Password must be 10–50 characters'
  if (!/\p{Lu}/u.test(password)) return 'Password must contain an uppercase letter'
  if (!/\p{Ll}/u.test(password)) return 'Password must contain a lowercase letter'
  if (!/\p{Nd}/u.test(password)) return 'Password must contain a digit'
  if (!/[^\p{L}\p{N}\s]/u.test(password)) return 'Password must contain a symbol'
  return null
}
export const passwordAllowed = (password: string) => passwordProblem(password) === null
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
