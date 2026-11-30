/**
 * La política de contraseña del CRM, en UN solo lugar.
 *
 * Este módulo no importa nada a propósito: la API (Node), la SPA (navegador)
 * y el CLI del operador consultan esta MISMA función, así que la regla no
 * puede divergir entre aplicaciones. El texto que se muestra al usuario es
 * presentación y vive aparte (mensaje en inglés para la API, en español para
 * la SPA); la regla, aquí.
 *
 * 10–50 caracteres con al menos una mayúscula, una minúscula, un número y un
 * símbolo. Los símbolos excluyen el espacio: un espacio final nunca cuenta.
 *
 * Las clases Unicode (`\p{Lu}`, `\p{Ll}`, `\p{Nd}`) cuentan cualquier
 * alfabeto, no solo el latino: una contraseña válida en cirílico o en
 * griego lo es, y una con mayúscula acentuada también.
 */

/** Caracteres mínimos de la contraseña. */
export const PASSWORD_MIN_LENGTH = 10
/** Caracteres máximos de la contraseña. */
export const PASSWORD_MAX_LENGTH = 50

/** Qué requisito incumplió una contraseña. `null` = cumple la política. */
export type PasswordProblem =
  | 'too_short'
  | 'too_long'
  | 'missing_uppercase'
  | 'missing_lowercase'
  | 'missing_digit'
  | 'missing_symbol'

/**
 * Dice QUÉ le falta a una contraseña, o `null` si cumple la política.
 * Sin efectos: no cuenta, no hashea, no escribe.
 */
export function passwordPolicyProblem(password: string): PasswordProblem | null {
  const length = [...password].length
  if (length < PASSWORD_MIN_LENGTH) return 'too_short'
  if (length > PASSWORD_MAX_LENGTH) return 'too_long'
  if (!/\p{Lu}/u.test(password)) return 'missing_uppercase'
  if (!/\p{Ll}/u.test(password)) return 'missing_lowercase'
  if (!/\p{Nd}/u.test(password)) return 'missing_digit'
  if (!/[^\p{L}\p{N}\s]/u.test(password)) return 'missing_symbol'
  return null
}
