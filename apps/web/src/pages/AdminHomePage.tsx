import { Link } from 'react-router-dom'
import { KeyRound, ScrollText, Settings2, ShieldCheck, Users } from 'lucide-react'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'

export default function AdminHomePage() {
  const profile = useAuthStore((state) => state.profile)
  const sections = [
    { to: '/users', title: 'Usuarios', description: 'Cuentas del equipo, estado y acceso.', icon: Users, permission: 'admin.viewAccounts' as const },
    { to: '/roles', title: 'Roles y permisos', description: 'Define qué acciones puede realizar cada perfil.', icon: KeyRound, permission: 'admin.manageRoles' as const },
    { to: '/audit?scope=conversation', title: 'Auditoría', description: 'Consulta quién tomó, reasignó o finalizó una atención, y los cambios en incidencias.', icon: ScrollText, permission: 'admin.viewAudit' as const },
    { to: '/categories', title: 'Categorías', description: 'Organiza los tipos de incidencias.', icon: Settings2, permission: 'category.create' as const },
    { to: '/themes', title: 'Proyectos y etapas', description: 'Configura los flujos de trabajo.', icon: ShieldCheck, permission: 'theme.create' as const },
  ].filter((item) => canWith(profile, item.permission))
  return <div className="space-y-5">
    <header className="rounded-2xl bg-white p-5"><h1 className="text-2xl font-semibold text-slate-900">Administración</h1><p className="mt-1 text-sm text-slate-500">Gestiona el equipo, el acceso y la configuración de soporte.</p></header>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{sections.map(({to,title,description,icon:Icon}) => <Link key={to} to={to} className="group rounded-2xl bg-white p-5 transition-colors hover:bg-[#062a63]/5"><span className="mb-4 inline-flex rounded-xl bg-[#062a63]/10 p-2 text-[#062a63]"><Icon size={19}/></span><h2 className="font-semibold text-slate-900">{title}</h2><p className="mt-1 text-sm text-slate-500">{description}</p></Link>)}</div>
  </div>
}
