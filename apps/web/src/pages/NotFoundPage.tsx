import { Link } from 'react-router-dom'
import { AuthLayout } from '@/components/auth/AuthLayout'

export function NotFoundPage() {
  return (
    <AuthLayout>
      <div className="text-center">
        <h1 className="apollo-auth-title">404</h1>
        <p className="apollo-auth-description mt-1">No encontramos esa ruta.</p>
        <Link to="/inbox" className="apollo-auth-submit mt-5">
          Ir a bandeja
        </Link>
      </div>
    </AuthLayout>
  )
}

export function ForbiddenPage() {
  return (
    <AuthLayout>
      <div className="text-center">
        <h1 className="apollo-auth-title">403</h1>
        <p className="apollo-auth-description mt-1">No tienes permisos para esa sección.</p>
        <Link to="/inbox" className="apollo-auth-submit mt-5">
          Volver a bandeja
        </Link>
      </div>
    </AuthLayout>
  )
}