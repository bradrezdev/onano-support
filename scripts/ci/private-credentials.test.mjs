import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const dir = new URL('../../supabase/migrations/', import.meta.url)
// Source-level guardrails only; supabase/ci/private-credentials.sql tests the database.
test('identity storage is additive and independent of Supabase Auth', () => {
  const files = readdirSync(dir).filter((path) => /^\d{14}_private_crm_credentials\.sql$/.test(path))
  assert.equal(files.length, 1, 'expected exactly one credential migration')
  const sql = readFileSync(new URL(files[0], dir), 'utf8').replace(/--[^\n]*/g, '')
  assert.match(sql, /create table crm_identity\.users\b/i)
  assert.match(sql, /enable row level security/i)
  assert.doesNotMatch(sql, /\b(?:auth|public|storage)\s*\.|\bsecurity definer\b|\binsert\s+into\b/i)
  const grants = sql.split(';').map(s => s.trim()).filter(s => /^grant\s/i.test(s))
  assert.ok(grants.length > 0)
  for (const grant of grants) assert.match(grant, /\bto crm_credential_writer$/i)
})
