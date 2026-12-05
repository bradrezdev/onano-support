import { Link } from 'react-router-dom'
import { homeRole } from '@/lib/homeRole'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'
import AdminHomePage from './AdminHomePage'
import DashboardPage from './DashboardPage'
import SupervisionPage from './SupervisionPage'

export default function RoleHomePage() {
  const profile = useAuthStore((s) => s.profile)
  const role = homeRole(profile)

  if (role === 'admin') return <AdminHomePage overview />
  if (role === 'supervisor') return <SupervisionPage personal />
  if (canWith(profile, 'conversation.read')) return <DashboardPage />

  return (
    <div className="space-y-4">
      <header className="card p-5">
        <h1 className="text-2xl font-semibold text-slate-900">Inicio</h1>
        <p className="mt-1 text-sm text-slate-500">Accede a las secciones disponibles para tu rol.</p>
      </header>
      {canWith(profile, 'ticket.read') && <Link className="btn-ghost min-h-11" to="/incidencias?assigned_to=me&active=1">Mis incidencias</Link>}
      {canWith(profile, 'conversation.reassign') && <Link className="btn-ghost min-h-11" to="/supervision">Supervisión</Link>}
    </div>
  )
}
