import { describe, expect, it } from 'vitest'
import { hashPassword, passwordAllowed, passwordProblem } from './crypto'

describe('private password policy', () => {
  it('accepts 10 to 50 characters with every required class', () => {
    expect(passwordAllowed('Ejemplo1!Clave')).toBe(true)
    expect(passwordAllowed('Aa1!' + 'x'.repeat(46))).toBe(true)
  })

  it('rejects lengths outside 10–50', () => {
    expect(passwordProblem('Aa1!abcde')).toBe('Password must be 10–50 characters')
    expect(passwordProblem('Aa1!' + 'x'.repeat(47))).toBe('Password must be 10–50 characters')
  })

  it('requires uppercase, lowercase, digit and symbol', () => {
    expect(passwordProblem('onano1234$')).toBe('Password must contain an uppercase letter')
    expect(passwordProblem('ONANO1234$')).toBe('Password must contain a lowercase letter')
    expect(passwordProblem('OnanoAbcd$')).toBe('Password must contain a digit')
    expect(passwordProblem('Ejemplo1Clave')).toBe('Password must contain a symbol')
  })

  it('does not count whitespace as a symbol', () => {
    expect(passwordProblem('Ejemplo1Clave ')).toBe('Password must contain a symbol')
  })

  it('refuses to hash a password that breaks the policy', () => {
    expect(() => hashPassword('short1A!')).toThrow('10–50 characters')
  })
})
