import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Eye, EyeOff } from 'lucide-react'
import { supabase } from '@/lib/supabase'

/**
 * Recuperación de contraseña.
 *
 * Son DOS momentos en la misma página:
 *
 *   1. El operador escribe su correo y pide un enlace. El correo no lo manda
 *      esta aplicación: lo manda Supabase (SMTP configurado en el proyecto).
 *      La respuesta es la MISMA exista o no la cuenta: una pantalla que dice
 *      «ese correo no existe» sirve para enumerar cuentas.
 *   2. El enlace llega con los tokens en el hash de la URL. El cliente de
 *      Supabase cambia ese hash por una sesión y el operador escribe la
 *      contraseña nueva.
 *
 * La validación se muestra CUANDO el operador ya interactuó con el campo
 * (o al intentar enviar), nunca mientras escribe: un error que aparece en
 * cada tecla distrae y hace que la gente cuenta mal.
 */

type Phase = 'request' | 'sent' | 'new-password' | 'done'

/** El mensaje que explica cómo arreglar el campo. */
function messageFor(input: HTMLInputElement, required: string): string | null {
  // La longitud se comprueba PRIMERO y aparte: `validity.tooShort` depende de
  // que el navegador sepa que el valor lo escribió la persona, y no todos los
  // motores lo saben. La regla no puede depender de eso.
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

/**
 * `validity.tooShort` solo se activa cuando el navegador sabe que el valor
 * lo escribió la persona (y no el navegador al rellenar). La longitud se
 * comprueba también aquí: la regla no puede depender de un aviso del
 * navegador que en algunos motores no llega.
 */
function tooShort(input: HTMLInputElement): boolean {
  return (
    input.minLength > 0 &&
    input.value.length > 0 &&
    input.value.length < input.minLength
  )
}

export default function PasswordResetPage() {
  const navigate = useNavigate()
  const [phase, setPhase] = useState<Phase>(() =>
    // El enlace de recuperación llega con los tokens en el hash. La página se
    // monta con el hash puesto, así que se lee al inicio y no hace falta
    // esperarlo en un efecto.
    window.location.hash.includes('type=recovery') ? 'new-password' : 'request',
  )
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  /**
   * Si el enlace llega con la página ya montada (navegación del lado del
   * cliente), el evento de autenticación es el que avisa de que el cambio de
   * contraseña está disponible.
   */
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setPhase('new-password')
    })
    return () => data.subscription.unsubscribe()
  }, [])

  async function requestLink(e: FormEvent) {
    e.preventDefault()
    const input = emailRef.current
    if (!input) return

    const message = messageFor(input, 'El correo es obligatorio.')
    setEmailError(message)
    if (message) {
      // El foco va al primer campo inválido: quien usa teclado no tiene que
      // huntarlo.
      input.focus()
      return
    }

    setSubmitting(true)
    setFormError(null)
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        // El enlace vuelve a ESTA página: el hash trae los tokens.
        redirectTo: `${window.location.origin}/recuperar-clave`,
      })
      if (error) {
        setFormError('No se pudo enviar el correo. Intenta más tarde.')
        return
      }
      setPhase('sent')
    } catch {
      setFormError('No se pudo enviar el correo. Intenta más tarde.')
    } finally {
      setSubmitting(false)
    }
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault()
    const input = passwordRef.current
    if (!input) return

    const message = messageFor(input, 'La contraseña es obligatoria.')
    setPasswordError(message)
    if (message) {
      input.focus()
      return
    }

    setSubmitting(true)
    setFormError(null)
    try {
      // Sin sesión de recuperación no hay cambio: el enlace venció o ya se
      // usó. Se dice claro y se pide uno nuevo.
      const { data: sessionData } = await supabase.auth.getSession()
      if (!sessionData.session) {
        setFormError('El enlace ya venció o se usó. Pide uno nuevo.')
        setPhase('request')
        return
      }
      const { error } = await supabase.auth.updateUser({ password })
      if (error) {
        setFormError('No se pudo guardar la contraseña. Intenta de nuevo.')
        return
      }
      setPhase('done')
    } catch {
      setFormError('No se pudo guardar la contraseña. Intenta de nuevo.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <div className="card w-full max-w-sm p-6">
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
                    if (emailError) setEmailError(null)
                  }}
                  onBlur={(e) => setEmailError(messageFor(e.currentTarget, 'El correo es obligatorio.'))}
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
                {emailError && (
                  <p id="reset-email-error" className="mt-1 text-sm text-red-700">
                    {emailError}
                  </p>
                )}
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
            <p className="mb-5 text-sm text-slate-600" role="status">
              Si ese correo tiene una cuenta, te enviamos un enlace para cambiar
              la contraseña. Revisa también la carpeta de spam.
            </p>
            <button
              type="button"
              className="btn-primary w-full"
              onClick={() => {
                setPhase('request')
                setEmailError(null)
                setFormError(null)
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
              Mínimo 6 caracteres.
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
                    minLength={6}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (passwordError) setPasswordError(null)
                    }}
                    onBlur={(e) =>
                      setPasswordError(messageFor(e.currentTarget, 'La contraseña es obligatoria.'))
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
                {passwordError && (
                  <p id="reset-password-error" className="mt-1 text-sm text-red-700">
                    {passwordError}
                  </p>
                )}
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
              onClick={() => navigate('/inbox', { replace: true })}
            >
              Entrar al CRM
            </button>
          </>
        )}
      </div>
    </div>
  )
}
