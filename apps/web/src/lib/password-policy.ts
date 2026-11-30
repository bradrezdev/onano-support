import { passwordPolicyProblem, type PasswordProblem } from '@policy'

/**
 * El mensaje que ve el operador, en español.
 *
 * La REGLA no vive aquí: viene de `@policy`, el mismo módulo que consulta la
 * API (misma función, mismos límites, mismas clases Unicode). Este archivo
 * solo traduce el problema a una frase.
 */
const MESSAGES: Record<PasswordProblem, string> = {
  too_short: 'La contraseña necesita entre 10 y 50 caracteres.',
  too_long: 'La contraseña necesita entre 10 y 50 caracteres.',
  missing_uppercase: 'La contraseña necesita al menos una mayúscula.',
  missing_lowercase: 'La contraseña necesita al menos una minúscula.',
  missing_digit: 'La contraseña necesita al menos un número.',
  missing_symbol: 'La contraseña necesita al menos un símbolo.',
}

/**
 * El mensaje de la política para un valor, o `null` si lo cumple.
 * Un valor vacío no es un error todavía: el campo required lo dice.
 */
export function passwordPolicyMessage(value: string): string | null {
  if (!value) return null
  const problem = passwordPolicyProblem(value)
  return problem ? MESSAGES[problem] : null
}
