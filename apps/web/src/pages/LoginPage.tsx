import { useRef, useState, type FormEvent } from 'react'
import { Navigate, Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuthStore } from '@/stores/auth'
import { AuthLayout, AuthSubmit } from '@/components/auth/AuthLayout'
import { useToast } from '@/components/ui/Toast'

interface LocationState {
  redirect?: string
}

export default function LoginPage() {
  const { session, signIn } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const redirect = (location.state as LocationState | null)?.redirect ?? '/'
  const toast = useToast()

  const [revealed, setRevealed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const [fieldError, setFieldError] = useState<{ field: 'email' | 'password'; message: string } | null>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const busy = useRef(false)

  if (session) return <Navigate to={redirect} replace />

  function reveal(value: string) {
    if (value.includes('@')) setRevealed(true)
    if (invalid) setInvalid(false)
    if (fieldError?.field === 'email') setFieldError(null)
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    // Read the actual controls, including credentials supplied by autofill.
    const email = emailRef.current?.value ?? ''
    const password = passwordRef.current?.value ?? ''
    if (busy.current) return
    if (!email.trim() || !emailRef.current?.validity.valid) {
      setFieldError({ field: 'email', message: 'Ingresa un correo electrónico válido.' })
      emailRef.current?.focus()
      return
    }
    if (!password) {
      setRevealed(true)
      setFieldError({ field: 'password', message: 'Ingresa tu contraseña.' })
      requestAnimationFrame(() => passwordRef.current?.focus())
      return
    }
    setFieldError(null)
    busy.current = true
    setSubmitting(true)
    setInvalid(false)
    try {
      await signIn(email.trim(), password)
      toast('Inicio de sesión exitoso', 'success')
      navigate(redirect, { replace: true })
    } catch (err) {
      setInvalid(true)
      toast((err as Error).message, 'error')
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout>
      <form className="flex flex-col gap-5" onSubmit={onSubmit} noValidate>
        <div>
          <header className="mb-4">
            <h1 className="apollo-auth-title">Inicia sesión</h1>
            <p className="apollo-auth-description">
              Ingresa tu correo electrónico y contraseña para acceder a ONANO Soporte.
            </p>
          </header>
          <div className="apollo-auth-fields" data-revealed={revealed || undefined}>
            <label htmlFor="login-email" className="sr-only">Correo</label>
            <input
              id="login-email" ref={emailRef} name="email" type="email" required
              placeholder="Correo electrónico" className="apollo-auth-input apollo-email"
              onInput={(event) => reveal(event.currentTarget.value)}
              onFocus={(event) => reveal(event.currentTarget.value)}
              autoComplete="username" inputMode="email" autoCapitalize="none"
              autoCorrect="off" spellCheck={false} aria-invalid={invalid || fieldError?.field === 'email'}
              aria-describedby={fieldError?.field === 'email' ? 'login-field-error' : undefined}
            />
            <div className="apollo-password-reveal" aria-hidden={!revealed}>
              <label htmlFor="login-password" className="sr-only">Contraseña</label>
              <input
                id="login-password" ref={passwordRef} name="password" type="password"
                required={revealed} tabIndex={revealed ? 0 : -1}
                placeholder="Contraseña" className="apollo-auth-input apollo-password"
                autoComplete="current-password" aria-invalid={invalid || fieldError?.field === 'password'}
                aria-describedby={fieldError?.field === 'password' ? 'login-field-error' : undefined}
                onInput={() => { setInvalid(false); if (fieldError?.field === 'password') setFieldError(null) }}
              />
            </div>
          </div>
          {fieldError && <p id="login-field-error" role="alert" className="mt-2 text-xs text-red-700">{fieldError.message}</p>}
        </div>
        <div className="mt-4"><AuthSubmit busy={submitting}>{submitting ? 'Iniciando sesión…' : 'Entrar'}</AuthSubmit></div>
        <Link to="/recuperar-clave" className="apollo-auth-link self-center">¿Olvidaste tu contraseña?</Link>
      </form>
    </AuthLayout>
  )
}
