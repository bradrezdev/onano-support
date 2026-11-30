import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { api } from '@/lib/api'
import { passwordPolicyMessage } from '@/lib/password-policy'

/**
 * Recuperación de contraseña (identidad privada del CRM).
 *
 * Son DOS momentos en la misma página:
 *
 *   1. El operador escribe su correo y pide un enlace. El correo lo manda la
 *      API (SMTP propio), no Supabase. La respuesta es la MISMA exista o no la
 *      cuenta: una pantalla que dice «ese correo no existe» sirve para
 *      enumerar cuentas.
 *   2. El enlace llega con el token en el hash de la URL. El operador escribe
 *      la contraseña nueva y la API la consume una sola vez.
 *
 * La respuesta es la misma incluso cuando el envío FALLA. El servidor solo
 * intenta mandar el correo si la cuenta existe, así que un error de envío solo
 * ocurre para una cuenta existente: enseñarlo en la pantalla convertiría la
 * página en un enumerador de cuentas. El error real va a la consola.
 *
 * La validación se muestra CUANDO el operador ya interactuó con el campo (o al
 * intentar enviar), nunca mientras escribe: un error que aparece en cada tecla
 * distrae y hace que la gente cuenta mal.
 *
 * El token se captura del hash ANTES de limpiar la URL, y limpiar el hash no
 * vuelve a montar la ruta: por eso la página vive en un componente con `key`
 * que cambia cuando llega un enlace nuevo.
 */

type Phase = 'request' | 'sent' | 'new-password' | 'done'

/** La misma política que aplica la API: 10–50, mayúscula, minúscula, número y símbolo. */
export { passwordPolicyMessage } from '@/lib/password-policy'

/**
 * `validity.tooShort` solo se activa cuando el navegador sabe que el valor
 * lo escribió la persona. La longitud se comprueba también aquí: la regla no
 * puede depender de un aviso del navegador que en algunos motores no llega.
 */
function tooShort(input: HTMLInputElement): boolean {
  return (
    input.minLength > 0 &&
    input.value.length > 0 &&
    input.value.length < input.minLength
  )
}

/** El mensaje que explica cómo arreglar el campo. */
function messageFor(input: HTMLInputElement, required: string): string | null {
  if (tooShort(input)) {
    return `La contraseña necesita al menos ${input.minLength} caracteres.`
  }
  if (input.validity.valid) return null
  if (input.validity.valueMissing) return required
  if (input.validity.typeMismatch) {
    return 'El correo no es válido. Escríbelo como nombre@empresa.com.'
  }
  return 'Revisa este campo.'
}

function resetToken() {
  return new URLSearchParams(window.location.hash.slice(1)).get('reset')
}

export default function PasswordResetPage() {
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    // Cambiar solo el fragmento no vuelve a montar la ruta. Cada enlace
    // empieza con su propio formulario, sin contraseña ni peticiones previas.
    function onHashChange() {
      if (resetToken()) setAttempt((previous) => previous + 1)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  return <PasswordResetForm key={attempt} />
}

function PasswordResetForm() {
  const navigate = useNavigate()
  const [token, setToken] = useState(() => resetToken())
  useEffect(() => {
    // El token nunca viaja en el query string ni se queda en la barra de
    // direcciones: se quita de la URL en cuanto se lee.
    if (window.location.hash) {
      history.replaceState(history.state, '', window.location.pathname + window.location.search)
    }
  }, [])
  const [phase, setPhase] = useState<Phase>(() => (token ? 'new-password' : 'request'))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const announceTimer = useRef<number | undefined>(undefined)
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => window.clearTimeout(announceTimer.current), [])

  /**
   * Una SOLA región viva para toda la página (así lo manda la guía): un error
   * que APARECE se anuncia, porque una región viva que se muestra por primera
   * vez no se anuncia de forma fiable. Se anuncia medio segundo después para
   * no hablar encima del campo que recibe el foco.
   */
  function announce(text: string | null) {
    window.clearTimeout(announceTimer.current)
    setAnnouncement('')
    if (!text) return
    announceTimer.current = window.setTimeout(() => setAnnouncement(text), 500)
  }

  /** Fija (o limpia) el error de un campo y lo anuncia. */
  function setFieldError(field: 'email' | 'password', message: string | null) {
    if (field === 'email') setEmailError(message)
    else setPasswordError(message)
    const label = field === 'email' ? 'Correo' : 'Nueva contraseña'
    announce(message ? `${label}: ${message}` : null)
  }

  async function requestLink(e: FormEvent) {
    e.preventDefault()
    const input = emailRef.current
    if (!input) return

    const message = messageFor(input, 'El correo es obligatorio.')
    setFieldError('email', message)
    if (message) {
      // El foco va al primer campo inválido: quien usa teclado no tiene que
      // huntarlo.
      input.focus()
      return
    }

    setSubmitting(true)
    try {
      await api.post('/api/identity/forgot', { email: email.trim() })
      setPhase('sent')
    } catch (e) {
      // El fallo va a la consola, NO a la pantalla: el servidor solo intenta
      // mandar el correo si la cuenta existe, así que el error distinguiría
      // «esta cuenta existe» de «esta cuenta no».
      console.warn('[auth] la petición del enlace de recuperación falló:', e)
      setPhase('sent')
    } finally {
      setSubmitting(false)
    }
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault()
    const input = passwordRef.current
    if (!input) return

    const message = messageFor(input, 'La contraseña es obligatoria.') ?? passwordPolicyMessage(password)
    setFieldError('password', message)
    if (message) {
      input.focus()
      return
    }

    setSubmitting(true)
    setFormError(null)
    try {
      await api.post('/api/identity/reset', { token, password })
      setToken(null)
      setPassword('')
      setPhase('done')
    } catch {
      setFormError('No se pudo cambiar la contraseña. Revisa el enlace o pide uno nuevo.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <div className="card w-full max-w-sm p-6">
        {/* Una sola región viva para toda la página. */}
        <div aria-live="polite" className="sr-only">
          {announcement}
        </div>

        {phase === 'request' && (
          <>
            <h1 className="mb-1 text-xl font-semibold text-slate-900">
              Recuperar contraseña
            </h1>
            <p className="mb-5 text-sm text-slate-500">
              Escribe tu correo y te enviamos un enlace para cambiar la
              contraseña.
            </p>

            {/* `noValidate`: la validación la hace esta página, no el
                navegador. El mensaje del navegador es una tooltip que no se
                puede leer con lector de pantalla ni queda en el DOM; el
                nuestro sí, y mueve el foco al campo que falla. */}
            <form className="space-y-3" onSubmit={requestLink} noValidate>
              <div>
                <label htmlFor="reset-email" className="mb-1 block text-sm text-slate-600">
                  Correo
                </label>
                <input
                  id="reset-email"
                  ref={emailRef}
                  name="email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value)
                    // Mientras escribe no se le regaña: el error solo
                    // aparece cuando ya terminó el campo (o al enviar).
                    if (emailError) setFieldError('email', null)
                  }}
                  onBlur={(e) =>
                    setFieldError(
                      'email',
                      messageFor(e.currentTarget, 'El correo es obligatorio.'),
                    )
                  }
                  autoComplete="username"
                  inputMode="email"
                  enterKeyHint="send"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={emailError ? 'true' : 'false'}
                  aria-describedby={emailError ? 'reset-email-error' : undefined}
                  className="input min-h-12"
                />
                {/* El mensaje vive siempre en la página y reserva su alto: si
                    apareciera de golpe, el layout se movería y el primer clic
                    del ratón se perdería. `aria-describedby` lo apunta solo
                    mientras el campo está inválido. */}
                <p id="reset-email-error" className="mt-1 min-h-5 text-sm text-red-700">
                  {emailError}
                </p>
              </div>

              <button type="submit" disabled={submitting} className="btn-primary w-full">
                {submitting ? 'Enviando…' : 'Enviar enlace'}
              </button>
            </form>

            <p className="mt-4 text-center text-sm">
              <Link to="/login" className="text-brand-700 hover:underline">
                Volver a iniciar sesión
              </Link>
            </p>
          </>
        )}

        {phase === 'sent' && (
          <>
            <h1 className="mb-1 text-xl font-semibold text-slate-900">
              Revisa tu correo
            </h1>
            {/* El texto es el MISMO exista o no la cuenta, y también si el
                envío falló: cualquier diferencia sería un oráculo de
                existencia. */}
            <p className="mb-5 text-sm text-slate-600" role="status">
              Si ese correo tiene una cuenta, te enviamos un enlace para cambiar
              la contraseña. Revisa también la carpeta de spam. Si no te llega
              en unos minutos, escríbenos y lo vemos.
            </p>
            <button
              type="button"
              className="btn-primary w-full"
              onClick={() => {
                setPhase('request')
                setFieldError('email', null)
              }}
            >
              Usar otro correo
            </button>
            <p className="mt-4 text-center text-sm">
              <Link to="/login" className="text-brand-700 hover:underline">
                Volver a iniciar sesión
              </Link>
            </p>
          </>
        )}

        {phase === 'new-password' && (
          <>
            <h1 className="mb-1 text-xl font-semibold text-slate-900">
              Elige tu nueva contraseña
            </h1>
            <p className="mb-5 text-sm text-slate-500">
              Entre 10 y 50 caracteres, con mayúscula, minúscula, número y símbolo.
            </p>

            <form className="space-y-3" onSubmit={savePassword} noValidate>
              <div>
                <label htmlFor="reset-password" className="mb-1 block text-sm text-slate-600">
                  Nueva contraseña
                </label>
                <div className="relative">
                  <input
                    id="reset-password"
                    ref={passwordRef}
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={10}
                    maxLength={50}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (passwordError) setFieldError('password', null)
                    }}
                    onBlur={(e) =>
                      setFieldError(
                        'password',
                        messageFor(e.currentTarget, 'La contraseña es obligatoria.') ??
                          passwordPolicyMessage(e.currentTarget.value),
                      )
                    }
                    autoComplete="new-password"
                    enterKeyHint="done"
                    aria-invalid={passwordError ? 'true' : 'false'}
                    aria-describedby={passwordError ? 'reset-password-error' : undefined}
                    className="input min-h-12 pr-11"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-pressed={showPassword}
                    aria-label={showPassword ? 'Ocultar la contraseña' : 'Mostrar la contraseña'}
                    className="absolute inset-y-0 right-0 grid w-11 place-items-center text-slate-500 hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <p id="reset-password-error" className="mt-1 min-h-5 text-sm text-red-700">
                  {passwordError}
                </p>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
                >
                  {formError}
                </div>
              )}

              <button type="submit" disabled={submitting} className="btn-primary w-full">
                {submitting ? 'Guardando…' : 'Guardar la nueva contraseña'}
              </button>
            </form>
          </>
        )}

        {phase === 'done' && (
          <>
            <h1 className="mb-1 text-xl font-semibold text-slate-900">
              Contraseña cambiada
            </h1>
            <p className="mb-5 text-sm text-slate-600" role="status">
              Ya puedes entrar con la contraseña nueva.
            </p>
            <button
              type="button"
              className="btn-primary w-full"
              onClick={() => navigate('/login', { replace: true })}
            >
              Entrar al CRM
            </button>
          </>
        )}
      </div>
    </div>
  )
}
