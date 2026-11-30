import { useState, type FormEvent } from 'react'
import { Navigate, Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuthStore } from '@/stores/auth'

interface LocationState {
  redirect?: string
}

export default function LoginPage() {
  const { session, signIn } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const redirect = (location.state as LocationState | null)?.redirect ?? '/inbox'

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (session) return <Navigate to={redirect} replace />

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await signIn(email, password)
      navigate(redirect, { replace: true })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4">
      <div className="card w-full max-w-sm p-6">
        <h1 className="mb-1 text-xl font-semibold text-slate-900">
          WhatsApp CRM
        </h1>
        <p className="mb-5 text-sm text-slate-500">Iniciar sesión</p>

        <form className="space-y-3" onSubmit={onSubmit}>
          <label htmlFor="login-email" className="sr-only">
            Correo
          </label>
          <input
            id="login-email"
            type="email"
            required
            placeholder="Correo"
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            spellCheck={false}
          />
          <label htmlFor="login-password" className="sr-only">
            Contraseña
          </label>
          <input
            id="login-password"
            type="password"
            required
            placeholder="Contraseña"
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="btn-primary w-full"
          >
            {submitting ? 'Enviando…' : 'Entrar'}
          </button>
        </form>

        <p className="mt-4 text-center text-sm">
          <Link to="/recuperar-clave" className="text-brand-700 hover:underline">
            ¿Olvidaste tu contraseña?
          </Link>
        </p>
      </div>
    </div>
  )
}