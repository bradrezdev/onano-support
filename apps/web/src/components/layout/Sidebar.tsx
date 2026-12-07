import { useId } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import {
  Inbox,
  Users,
  Ticket,
  Layers,
  FolderTree,
  FolderKanban,
  ShieldCheck,
  Palette,
  ScrollText,
  Trash2,
  KeyRound,
  LayoutDashboard,
  MoreHorizontal,
  UserRound,
  ClipboardList,
  Settings,
} from 'lucide-react'
import { useAuthStore } from '@/stores/auth'
import { canWith } from '@/lib/permissions'
import clsx from 'clsx'

const items = [
  { to: '/', label: 'Pendientes', icon: LayoutDashboard },
  { to: '/inbox', label: 'Conversaciones', icon: Inbox, permission: 'conversation.read' },
  // "Clientes", not "Contactos": the records here are the people the company
  // serves, not a directory of contacts to call. They have no login.
  { to: '/contacts', label: 'Clientes', icon: Users, permission: 'contact.read' },
  { to: '/incidencias', label: 'Incidencias', icon: Ticket, permission: 'ticket.read' },
  { to: '/pipeline', label: 'Flujos de trabajo', icon: Layers, permission: 'ticket.read' },
] as const

const administrationPermissions = [
  'admin.viewAccounts',
  'admin.manageRoles',
  'admin.viewAudit',
  'category.create',
  'theme.create',
] as const

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  clsx(
    'flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
    isActive
      ? 'bg-[#e7f2f2] text-[#246c72]'
      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
  )

export function Sidebar({ mobile = false, hasUnread = false }: { mobile?: boolean; hasUnread?: boolean }) {
  const unreadDescription = useId()
  const unreadDot = (to: string, isMobile = false) => to === '/inbox' && hasUnread && (
    <>
      <span aria-hidden="true" className={clsx('h-2 w-2 rounded-full bg-[#087f74] ring-2 ring-white',
        isMobile ? 'absolute -right-1 -top-0.5' : 'ml-auto shrink-0')} />
      <span id={unreadDescription} className="sr-only" aria-hidden="true">Hay mensajes sin leer</span>
    </>
  )
  const { pathname } = useLocation()
  const { profile } = useAuthStore()

  // Permission-driven, not role-driven (R2): a custom role granted
  // admin.viewAudit sees the audit page even though it is not "admin".
  const showUsers = canWith(profile, 'admin.viewAccounts')
  const showCategories = canWith(profile, 'category.create')
  const showThemes = canWith(profile, 'theme.create')
  const showAudit = canWith(profile, 'admin.viewAudit')
  const showTrash = canWith(profile, 'ticket.delete')
  const showSupervision = canWith(profile, 'conversation.reassign')
  const showAdmin = administrationPermissions.some((permission) => canWith(profile, permission))

  const visible = items.filter((item) => !('permission' in item) || canWith(profile, item.permission))
  const secondaryLinks = (
    <>
      {showSupervision && <NavLink to="/supervision" className={navLinkClass}><ClipboardList size={16} /> Supervisión</NavLink>}
      {showAdmin && <NavLink to="/administracion" className={navLinkClass}><Settings size={16} /> Administración</NavLink>}

        {showUsers && (
          <NavLink to="/users" className={navLinkClass}>
            <ShieldCheck size={16} />
            Usuarios
          </NavLink>
        )}

        {showUsers && canWith(profile, 'admin.manageRoles') && (
          <>
            <NavLink to="/roles" className={navLinkClass} end>
              <KeyRound size={16} />
              Roles
            </NavLink>
            <NavLink to="/roles/colors" className={navLinkClass}>
              <Palette size={16} />
              Colores de rol
            </NavLink>
          </>
        )}

        {showCategories && (
          <NavLink to="/categories" className={navLinkClass}>
            <FolderTree size={16} />
            Categorías
          </NavLink>
        )}
        {showThemes && (
          <NavLink to="/themes" className={navLinkClass}>
            {/* FolderKanban, not Palette: a project is a body of work that moves
                through phases. The paint palette belonged to the old "Tema"
                name and meant nothing here. */}
            <FolderKanban size={16} />
            Proyectos
          </NavLink>
        )}
        {showAudit && (
          <NavLink to="/audit" className={navLinkClass}>
            <ScrollText size={16} />
            Auditoría
          </NavLink>
        )}
        {showTrash && (
          <NavLink to="/incidencias/papelera" end className={navLinkClass}>
            <Trash2 size={16} />
            Papelera
          </NavLink>
        )}
    </>
  )

  if (mobile) {
    if (/^\/inbox\/.+/.test(pathname)) return null
    const primary = visible.filter(({ to }) => to !== '/' && to !== '/pipeline')
    return (
      <nav aria-label="Navegación móvil" className="relative z-30 flex shrink-0 border-t border-slate-200 bg-white pb-[calc(env(safe-area-inset-bottom,0px)+8px)] lg:hidden">
        {primary.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} aria-describedby={to === '/inbox' && hasUnread ? unreadDescription : undefined} className={({ isActive }) => clsx(
            'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 text-xs',
            isActive ? 'bg-[#f0f7f7] font-semibold text-[#246c72]' : 'text-slate-600',
          )}>
            <span className="relative"><Icon size={18} />{unreadDot(to, true)}</span>
            <span className="truncate">{label}</span>
          </NavLink>
        ))}
        <details key={pathname} className="min-w-0 flex-1">
          <summary className="flex min-h-14 cursor-pointer list-none flex-col items-center justify-center gap-1 px-1 text-xs text-slate-600 [&::-webkit-details-marker]:hidden">
            <MoreHorizontal size={18} />
            Más
          </summary>
          <div className="absolute inset-x-2 bottom-full mb-2 max-h-[60dvh] overflow-y-auto rounded-2xl bg-white p-2 shadow-lg ring-1 ring-slate-200">
            {visible.filter(({ to }) => to === '/' || to === '/pipeline').map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} end={to === '/'} className={navLinkClass}>
                <Icon size={16} />
                {label}
              </NavLink>
            ))}
            {secondaryLinks}
            <NavLink to="/profile" className={navLinkClass}><UserRound size={16} /> Mi perfil</NavLink>
          </div>
        </details>
      </nav>
    )
  }

  return (
    <aside className="hidden w-52 shrink-0 flex-col bg-white lg:flex">
      <div className="flex h-14 items-center px-4 text-base font-semibold text-[#062A63]">ONANO Soporte</div>
      <nav aria-label="Navegación principal" className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
        {visible.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} end={to === '/' || to === '/incidencias' && pathname === '/incidencias/papelera'} aria-describedby={to === '/inbox' && hasUnread ? unreadDescription : undefined} className={navLinkClass}>
            <Icon size={16} />
            {label}
            {unreadDot(to)}
          </NavLink>
        ))}
        {secondaryLinks}
      </nav>
    </aside>
  )
}
