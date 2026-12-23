import type { ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="apollo-auth">
      <div className="apollo-auth-content">
        <div className="apollo-auth-logo">
          <img src="/onano-logo.svg" alt="ONANO Global" width={240} height={87} draggable={false} />
        </div>
        {children}
      </div>
    </main>
  )
}

export function AuthSubmit({ children, busy = false, type = 'submit', onClick }: {
  children: ReactNode
  busy?: boolean
  type?: 'submit' | 'button'
  onClick?: () => void
}) {
  return (
    <button type={type} className="apollo-auth-submit" disabled={busy} onClick={onClick}>
      {busy && <LoaderCircle size={18} aria-hidden="true" className="motion-safe:animate-spin" />}
      {children}
    </button>
  )
}
