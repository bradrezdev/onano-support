import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton'
import { useAuthStore } from '@/stores/auth'

export function ProtectedRoute() {
  const { initialized, session } = useAuthStore()
  const location = useLocation()

  if (!initialized) {
    return (
      <div className="mx-auto max-w-3xl p-4"><LoadingSkeleton label="Cargando sesión…" /></div>
    )
  }

  if (!session) {
    return <Navigate to="/login" replace state={{ redirect: location.pathname + location.search + location.hash }} />
  }

  return <Outlet />
}