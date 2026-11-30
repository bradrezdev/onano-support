import { describe, expect, it } from 'vitest'
import { passwordPolicyMessage } from './password-policy'
import { passwordPolicyProblem } from '@policy'

describe('política de contraseña (SPA)', () => {
  it('acepta una contraseña que cumple la política', () => {
    expect(passwordPolicyMessage('Ejemplo1!Clave')).toBeNull()
  })

  it('no acusa a un campo vacío antes de que el operador escriba', () => {
    expect(passwordPolicyMessage('')).toBeNull()
  })

  it('decide lo mismo que la regla compartida con la API', () => {
    const muestras = [
      'Ejemplo1!Clave',
      'Ejemplo1Clave ',
      'Corta1!',
      'onano1234$',
      'ONANO1234$',
      'OnanoAbcd$',
      'Ejemplo1!Clave',
      'ÄÖÜabcd1234$',
      'Ñ12345678$',
      'Aa1!' + 'x'.repeat(47),
    ]
    for (const valor of muestras) {
      expect(passwordPolicyMessage(valor) !== null, `valor: ${valor}`).toBe(
        passwordPolicyProblem(valor) !== null,
      )
    }
  })

  it('acepta alfabetos no latinos: la regla es Unicode, no ASCII', () => {
    expect(passwordPolicyMessage('Пароль123$')).toBeNull()
  })
})
