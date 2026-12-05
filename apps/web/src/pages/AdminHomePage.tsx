import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ClipboardList, KeyRound, ScrollText, Settings2, ShieldCheck, Users } from 'lucide-react'
import { api } from '@/lib/api'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'

const groups = [
  {
    title: 'Equipo y acceso',
    links: [
      { to: '/users', title: 'Usuarios', description: 'Gestiona las cuentas de supervisores y agentes.', icon: Users, permission: 'admin.viewAccounts' },
      { to: '/roles', title: 'Roles y permisos', description: 'Define qué puede hacer cada perfil.', icon: KeyRound, permission: 'admin.manageRoles' },
    ],
  },
  {
    title: 'Seguimiento de la operación',
    links: [
      { to: '/supervision', title: 'Ver Supervisión', description: 'Consulta la cola, las solicitudes de apoyo y la carga del equipo.', icon: ClipboardList, permission: 'conversation.reassign', overviewOnly: true },
      { to: '/audit', title: 'Auditoría', description: 'Revisa los cambios registrados por el equipo.', icon: ScrollText, permission: 'admin.viewAudit' },
    ],
  },
  {
    title: 'Configuración de soporte',
    links: [
      { to: '/categories', title: 'Categorías', description: 'Organiza los tipos de incidencias.', icon: Settings2, permission: 'category.create' },
      { to: '/themes', title: 'Proyectos y etapas', description: 'Configura los flujos de trabajo.', icon: ShieldCheck, permission: 'theme.create' },
    ],
  },
] as const

export default function AdminHomePage({ overview = false }: { overview?: boolean }) {
  const profile = useAuthStore((s) => s.profile)
  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <header className="card p-5 sm:p-6">
        <h1 className="text-2xl font-semibold text-slate-900">{overview ? 'Administración' : 'Configuración'}</h1>
        <p className="mt-1 text-sm text-slate-500">{overview
          ? 'Gestiona a los supervisores y al equipo de soporte, sus permisos y los flujos de trabajo.'
          : 'Consulta y ajusta las opciones disponibles para tu rol.'}</p>
      </header>
      {overview && canWith(profile, 'admin.viewAccounts') && <StaffOverview />}
      {groups.map(({ title, links }) => {
        const visible = links.filter((item) => (overview || !('overviewOnly' in item)) && canWith(profile, item.permission))
        if (!visible.length) return null
        return (
          <section key={title} className="space-y-2">
            <h2 className="font-semibold text-slate-900">{title}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {visible.map(({ to, title: label, description, icon: Icon }) => (
                <Link key={to} to={to} className="card flex min-h-16 items-center gap-3 p-4 transition-colors hover:bg-slate-50">
                  <Icon size={19} className="shrink-0 text-brand-700" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-900">{label}</span>
                    <span className="mt-1 block text-xs text-slate-600">{description}</span>
                  </span>
                  <ArrowRight size={16} className="shrink-0 text-slate-500" aria-hidden="true" />
                </Link>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function StaffOverview() {
  const [staff, setStaff] = useState<{ supervisors: number; support: number } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void api.get<{ data: { supervisors: number; support: number } }>('/api/admin/overview')
      .then(({ data }) => { if (active) setStaff(data) })
      .catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])

  if (failed) return <p role="status" className="text-sm text-slate-600">No se pudieron consultar las cuentas activas.</p>
  if (!staff) return <p role="status" className="text-sm text-slate-600">Consultando las cuentas activas…</p>
  return (
    <dl aria-label="Cuentas activas" className="card grid grid-cols-2 divide-x divide-slate-100">
      <div className="min-w-0 p-4">
        <dt className="text-sm text-slate-600">Supervisores activos</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{staff.supervisors}</dd>
      </div>
      <div className="min-w-0 p-4">
        <dt className="text-sm text-slate-600">Agentes de soporte activos</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{staff.support}</dd>
      </div>
    </dl>
  )
}
