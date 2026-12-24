import { describe, expect, it } from 'vitest'
import { shouldReloadChunk } from './chunkRecovery'

const stale = new TypeError("'text/html' is not a valid JavaScript MIME type for module script")

function storage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

describe('chunk recovery', () => {
  it('recovers a Safari MIME error once, without a reload loop', () => {
    const store = storage()
    expect(shouldReloadChunk(stale, true, store, 1000)).toBe(true)
    expect(shouldReloadChunk(stale, true, store, 1100)).toBe(false)
    expect(shouldReloadChunk(stale, true, store, 62000)).toBe(true)
  })
  it('recognizes Chromium chunk failures', () => {
    expect(shouldReloadChunk(new TypeError('Failed to fetch dynamically imported module'), true, storage(), 1000)).toBe(true)
  })
  it('does not reload when offline or for unrelated failures', () => {
    const store = storage()
    expect(shouldReloadChunk(stale, false, store, 1000)).toBe(false)
    expect(shouldReloadChunk(new Error('Unexpected response'), true, store, 1000)).toBe(false)
    expect(shouldReloadChunk(stale, true, store, 1000)).toBe(true)
  })
  it('does not reload if the guard cannot be saved', () => {
    const store = { getItem: () => null, setItem: () => { throw new Error('blocked storage') } }
    expect(shouldReloadChunk(stale, true, store, 1000)).toBe(false)
  })
})
