import { Link } from 'react-router-dom'
import { ChevronRight, ClipboardList, KeyRound, ScrollText, Settings2, ShieldCheck, Users, Inbox } from 'lucide-react'
import { canWith, type Permission } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'

const groups = [
  { title: 'Equipo y operación', description: 'Supervisa la atención, asigna responsables y gestiona el acceso del equipo.', items: [
    { to: '/supervision', title: 'Supervisión', description: 'Solicitudes de apoyo y carga de trabajo.', icon: ClipboardList, permission: 'conversation.reassign' },
    { to: '/users', title: 'Usuarios', description: 'Cuentas, supervisores y estado de acceso.', icon: Users, permission: 'admin.viewAccounts' },
    { to: '/roles', title: 'Roles y permisos', description: 'Define qué puede hacer cada perfil.', icon: KeyRound, permission: 'admin.manageRoles' },
    { to: '/pendientes', title: 'Mis pendientes', description: 'Retoma tus propias atenciones.', icon: Inbox, permission: 'conversation.read' },
  ] },
  { title: 'Configuración de incidencias', description: 'Define cómo se clasifican y se atienden los casos.', items: [
    { to: '/categories', title: 'Categorías', description: 'Tipos de incidencias.', icon: Settings2, permission: 'category.create' },
    { to: '/themes', title: 'Proyectos y etapas', description: 'Organiza los procesos de trabajo.', icon: ShieldCheck, permission: 'theme.create' },
  ] },
  { title: 'Control y seguimiento', description: 'Consulta los registros de cambios del CRM.', items: [
    { to: '/audit?scope=conversation', title: 'Auditoría', description: 'Historial de atenciones y cambios en incidencias.', icon: ScrollText, permission: 'admin.viewAudit' },
  ] },
] satisfies Array<{title:string; description:string; items: Array<{to:string;title:string;description:string;icon:typeof Users;permission:Permission}>}>

export default function AdminHomePage() {
  const profile = useAuthStore(state => state.profile)
  return (
    <div className="mx-auto max-w-3xl space-y-7">
      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Administración</h1>
        <p className="mt-1 text-sm text-slate-500">Gestiona el equipo y la operación de soporte.</p>
      </header>
      {groups.map(group => {
        const items = group.items.filter(item => canWith(profile, item.permission))
        if (!items.length) return null
        return <section key={group.title} className="space-y-2">
          <h2 className="ios-settings-title">{group.title}</h2>
          <div className="ios-settings-group divide-y divide-slate-100">
            {items.map(({to,title,description,icon:Icon}) => (
              <Link to={to} key={to} className="ios-settings-row hover:bg-slate-50">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#062a63]/10 text-[#062a63]"><Icon size={18} aria-hidden="true" /></span>
                <span className="min-w-0 flex-1"><span className="block font-semibold">{title}</span><span className="mt-0.5 block text-xs text-slate-500">{description}</span></span>
                <ChevronRight size={18} className="shrink-0 text-slate-400" aria-hidden="true" />
              </Link>
            ))}
          </div>
          <p className="ios-settings-description">{group.description}</p>
        </section>
      })}
    </div>
  )
}
