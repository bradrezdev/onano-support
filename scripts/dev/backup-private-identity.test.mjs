import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./backup-private-identity.sh', import.meta.url))
for (const mode of ['pilot', 'cutover']) test(`isolated ${mode} restore ignores ambient database settings`, () => {
  const result = spawnSync('bash', [script, mode], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: 'postgres://unused.invalid/',
      PGHOST: 'unused.invalid', ORIGIN_PROJECT: 'must-not-be-used' },
  })
  const output = result.stdout + result.stderr
  assert.doesNotMatch(output, /\$argon2id\$|postgres(?:ql)?:\/\/|[a-f0-9]{64}/i)
  assert.equal(result.status, 0, output)
  assert.match(output, /PASS: restored UUID, custom role, permissions and Argon2id/)
  assert.match(output, /PASS: old session and reset rejected/)
  assert.match(output, /PASS: fresh session resolved to the restored account/)
  assert.match(output, /PASS: dedicated privileges/)
  assert.ok(output.includes(`PASS: ${mode} profile FK`))
})

test('remote Docker endpoints are rejected before container creation', () => {
  const result = spawnSync('bash', [script], {encoding: 'utf8',
    env: {...process.env, DOCKER_CONTEXT:'', DOCKER_HOST:'tcp://unreachable.invalid:2376'}})
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Local Docker socket required/)
})
