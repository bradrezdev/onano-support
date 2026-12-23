import { describe, it, expect } from 'vitest'
import { previewSnippet, mergeConversationMessages, type ConversationMessage } from './conversations'

describe('previewSnippet', () => {
  it('returns empty-sentinel for null/undefined', () => {
    expect(previewSnippet(null)).toBe('(sin contenido)')
    expect(previewSnippet(undefined as unknown as null)).toBe('(sin contenido)')
  })

  it('returns one-line text trimmed', () => {
    expect(previewSnippet('hola mundo')).toBe('hola mundo')
    expect(previewSnippet('   espacios   ')).toBe('espacios')
  })

  it('collapses internal whitespace into single spaces', () => {
    expect(previewSnippet('hola\nmundo\tcruel')).toBe('hola mundo cruel')
    expect(previewSnippet('a  b   c')).toBe('a b c')
  })

  it('truncates with ellipsis beyond default 80 chars', () => {
    const longText = 'a'.repeat(120)
    const out = previewSnippet(longText)
    expect(out.endsWith('…')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(80)
  })

  it('does not truncate text exactly at the limit', () => {
    const text = 'a'.repeat(80)
    expect(previewSnippet(text)).toBe(text)
  })

  it('honors custom max', () => {
    expect(previewSnippet('abcdefghij', 5)).toBe('abcd…')
    expect(previewSnippet('abcd', 5)).toBe('abcd')
  })

  it('treats empty string as missing content (UI placeholder)', () => {
    // Empty body is equivalent to no message body for UX — show the placeholder.
    expect(previewSnippet('')).toBe('(sin contenido)')
  })
})

describe('mergeConversationMessages', () => {
  const message: ConversationMessage = { id: 'm1', conversation_id: 'c1', direction: 'out', body: 'Hola', twilio_sid: 'SM1', twilio_status: 'sent', sent_by_id: 'a1', created_at: '2026-12-23T12:00:00Z', media_urls: [] }
  it('preserves identity for unchanged polling responses', () => {
    const messages = [message]
    expect(mergeConversationMessages(messages, [{ ...message, media_urls: [] }])).toBe(messages)
  })
  it('retains delivery changes and new messages in chronological order', () => {
    const messages = [message]
    const newer = { ...message, id: 'm2', created_at: '2026-12-23T12:00:01Z' }
    expect(mergeConversationMessages(messages, [newer, { ...message, twilio_status: 'delivered' }])).toEqual([{ ...message, twilio_status: 'delivered' }, newer])
  })
})
