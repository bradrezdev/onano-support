import { lazy } from 'react'
import { createBrowserRouter, Link, Navigate, useLocation, useParams } from 'react-router-dom'
import { homeKind } from '@/lib/home'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'
import { AppShell } from '@/components/layout/AppShell'
import { ProtectedRoute } from '@/components/layout/ProtectedRoute'
import { RoleGuard } from '@/components/layout/RoleGuard'
import LoginPage from '@/pages/LoginPage'
import { NotFoundPage, ForbiddenPage } from '@/pages/NotFoundPage'

// Keep the login eager; authenticated routes load their own JS on demand.
const PasswordResetPage = lazy(() => import('@/pages/PasswordResetPage'))
const DashboardPage = lazy(() => import('@/pages/DashboardPage'))
const ConversationDetailPage = lazy(() => import('@/pages/ConversationDetailPage'))
const ContactsPage = lazy(() => import('@/pages/ContactsPage'))
const ContactDetailPage = lazy(() => import('@/pages/ContactDetailPage'))
const CategoriesPage = lazy(() => import('@/pages/CategoriesPage'))
const TicketsPage = lazy(() => import('@/pages/TicketsPage'))
const TicketNewPage = lazy(() => import('@/pages/TicketNewPage'))
const TicketDetailPage = lazy(() => import('@/pages/TicketDetailPage'))
const ThemesPage = lazy(() => import('@/pages/ThemesPage'))
const FlowEditorPage = lazy(() => import('@/pages/FlowEditorPage'))
const UsersPage = lazy(() => import('@/pages/UsersPage'))
const UserDetailPage = lazy(() => import('@/pages/UserDetailPage'))
const AuditPage = lazy(() => import('@/pages/AuditPage'))
const TrashPage = lazy(() => import('@/pages/TrashPage'))
const RolesPage = lazy(() => import('@/pages/RolesPage'))
const RoleColorsPage = lazy(() => import('@/pages/RoleColorsPage'))
const ProfilePage = lazy(() => import('@/pages/ProfilePage'))
const SupervisionPage = lazy(() => import('@/pages/SupervisionPage'))
const AdminHomePage = lazy(() => import('@/pages/AdminHomePage'))

function HomeRoute() {
  const profile = useAuthStore(state => state.profile)
  const kind = homeKind(profile)
  if (kind === 'administration') return <AdminHomePage />
  if (kind === 'supervision') return <SupervisionPage />
  if (kind === 'pending') return <DashboardPage />
  return <div className="mx-auto max-w-xl space-y-4">
    <h1 className="text-2xl font-semibold">Inicio</h1>
    <div className="ios-settings-group">
      {canWith(profile, 'ticket.read') && <Link className="ios-settings-row" to="/incidencias">Incidencias</Link>}
      {canWith(profile, 'contact.read') && <Link className="ios-settings-row" to="/contacts">Clientes</Link>}
      <Link className="ios-settings-row" to="/profile">Mi perfil</Link>
    </div>
  </div>
}

function IncidentDetailRoute() {
  const { id } = useParams()
  // Drafts and open attachments belong to one case, even when moving
  // between two detail URLs without visiting the list.
  return <TicketDetailPage key={id} />
}

function LegacyIncidentRedirect({ destination }: { destination?: string }) {
  const { id } = useParams()
  const { search, hash, state } = useLocation()
  const pathname = destination ?? (id ? `/incidencias/${encodeURIComponent(id)}` : '/incidencias')

  return <Navigate to={{ pathname, search, hash }} replace state={state} />
}

function RouteErrorPage() {
  return <main className="grid min-h-dvh place-items-center bg-slate-50 p-6">
    <section className="w-full max-w-sm space-y-4 text-center" role="alert">
      <h1 className="text-2xl font-semibold text-slate-900">No se pudo cargar la página</h1>
      <p className="text-sm text-slate-600">Comprueba tu conexión o vuelve a cargar la aplicación. Es posible que haya una versión nueva.</p>
      <button type="button" className="btn-primary min-h-12 w-full rounded-full" onClick={() => window.location.reload()}>Volver a cargar</button>
    </section>
  </main>
}

export const router = createBrowserRouter(
  [{ errorElement: <RouteErrorPage />, children: [
    { path: '/login', element: <LoginPage /> },
    { path: '/recuperar-clave', element: <PasswordResetPage /> },
    { path: '/403', element: <ForbiddenPage /> },
    {
      element: <ProtectedRoute />,
      children: [
        {
          element: <AppShell />,
          children: [
            { path: '/', element: <HomeRoute /> },
            { element: <RoleGuard allow={['conversation.read']} />, children: [{ path: '/pendientes', element: <DashboardPage /> }] },
            { path: '/profile', element: <ProfilePage /> },
            { element: <RoleGuard allow={['conversation.reassign']} />, children: [{ path: '/supervision', element: <SupervisionPage /> }] },
            { element: <RoleGuard allow={['admin.viewAccounts', 'admin.manageRoles', 'admin.viewAudit', 'category.create', 'theme.create']} />, children: [{ path: '/administracion', element: <AdminHomePage /> }] },
            { path: '/inbox/:id?', element: <ConversationDetailPage /> },
            { path: '/contacts', element: <ContactsPage /> },
            { path: '/contacts/:id', element: <ContactDetailPage /> },
            { path: '/incidencias', element: <TicketsPage /> },
            { path: '/incidencias/nueva', element: <TicketNewPage /> },
            { path: '/incidencias/:id', element: <IncidentDetailRoute /> },
            { path: '/tickets/new', element: <LegacyIncidentRedirect destination="/incidencias/nueva" /> },
            { path: '/tickets/trash', element: <LegacyIncidentRedirect destination="/incidencias/papelera" /> },
            { path: '/tickets/:id?', element: <LegacyIncidentRedirect /> },
            { path: '/pipeline', element: <LegacyIncidentRedirect destination="/incidencias" /> },
            { path: '/users', element: <UsersPage /> },
            { path: '/users/:id', element: <UserDetailPage /> },
            {
              // Permission-gated, not admin-gated: a custom role holding any
              // of these keys renders the page (R2).
              element: (
                <RoleGuard
                  allow={[
                    'admin.viewAccounts',
                    'category.create',
                    'theme.create',
                    'admin.viewAudit',
                    'admin.manageRoles',
                    'ticket.delete',
                  ]}
                />
              ),
              children: [
                { path: '/categories', element: <CategoriesPage /> },
                { path: '/themes', element: <ThemesPage /> },
                { path: '/themes/:id', element: <FlowEditorPage /> },
                { path: '/audit', element: <AuditPage /> },
                { path: '/roles', element: <RolesPage /> },
                { path: '/roles/colors', element: <RoleColorsPage /> },
                { path: '/incidencias/papelera', element: <TrashPage /> },
              ],
            },
          ],
        },
      ],
    },
    { path: '*', element: <NotFoundPage /> },
  ] }],
  {
    future: {
      v7_relativeSplatPath: true,
    },
  },
)
