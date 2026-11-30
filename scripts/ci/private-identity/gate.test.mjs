import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validate, required } from './gate.mjs'

test('zero, skipped, duplicated or failed controls never pass', () => {
  const complete = required.map(name => `PASS ${name}`)
  assert.doesNotThrow(() => validate(complete))
  for (const report of [[], complete.slice(1), [...complete, complete[0]],
    [...complete.slice(1), 'FAIL login'], ['PASS'], [...complete, 'SKIP recovery']]) {
    assert.throws(() => validate(report))
  }
})
