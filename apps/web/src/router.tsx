import { createBrowserRouter, Navigate, useLocation, useParams } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { ProtectedRoute } from '@/components/layout/ProtectedRoute'
import { RoleGuard } from '@/components/layout/RoleGuard'
import LoginPage from '@/pages/LoginPage'
import PasswordResetPage from '@/pages/PasswordResetPage'
import RoleHomePage from '@/pages/RoleHomePage'
import { homeRole } from '@/lib/homeRole'
import { useAuthStore } from '@/stores/auth'
import ConversationDetailPage from '@/pages/ConversationDetailPage'
import ContactsPage from '@/pages/ContactsPage'
import ContactDetailPage from '@/pages/ContactDetailPage'
import CategoriesPage from '@/pages/CategoriesPage'
import TicketsPage from '@/pages/TicketsPage'
import TicketNewPage from '@/pages/TicketNewPage'
import TicketDetailPage from '@/pages/TicketDetailPage'
import { NotFoundPage, ForbiddenPage } from '@/pages/NotFoundPage'
import ThemesPage from '@/pages/ThemesPage'
import FlowEditorPage from '@/pages/FlowEditorPage'
import PipelinePage from '@/pages/PipelinePage'
import UsersPage from '@/pages/UsersPage'
import UserDetailPage from '@/pages/UserDetailPage'
import AuditPage from '@/pages/AuditPage'
import TrashPage from '@/pages/TrashPage'
import RolesPage from '@/pages/RolesPage'
import RoleColorsPage from '@/pages/RoleColorsPage'
import ProfilePage from '@/pages/ProfilePage'
import SupervisionPage from '@/pages/SupervisionPage'
import AdminHomePage from '@/pages/AdminHomePage'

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

function RoleWorkspaceRoute({ workspace }: { workspace: 'supervisor' | 'admin' }) {
  const profile = useAuthStore((s) => s.profile)
  if (homeRole(profile) === workspace) return <Navigate to="/" replace />
  return workspace === 'supervisor' ? <SupervisionPage /> : <AdminHomePage />
}

export const router = createBrowserRouter(
  [
    { path: '/login', element: <LoginPage /> },
    { path: '/recuperar-clave', element: <PasswordResetPage /> },
    { path: '/403', element: <ForbiddenPage /> },
    {
      element: <ProtectedRoute />,
      children: [
        {
          element: <AppShell />,
          children: [
            { path: '/', element: <RoleHomePage /> },
            { path: '/profile', element: <ProfilePage /> },
            { element: <RoleGuard allow={['conversation.reassign']} />, children: [{ path: '/supervision', element: <RoleWorkspaceRoute workspace="supervisor" /> }] },
            { element: <RoleGuard allow={['admin.viewAccounts', 'admin.manageRoles', 'admin.viewAudit', 'category.create', 'theme.create']} />, children: [{ path: '/administracion', element: <RoleWorkspaceRoute workspace="admin" /> }] },
            { path: '/inbox/:id?', element: <ConversationDetailPage /> },
            { path: '/contacts', element: <ContactsPage /> },
            { path: '/contacts/:id', element: <ContactDetailPage /> },
            { path: '/incidencias', element: <TicketsPage /> },
            { path: '/incidencias/nueva', element: <TicketNewPage /> },
            { path: '/incidencias/:id', element: <IncidentDetailRoute /> },
            { path: '/tickets/new', element: <LegacyIncidentRedirect destination="/incidencias/nueva" /> },
            { path: '/tickets/trash', element: <LegacyIncidentRedirect destination="/incidencias/papelera" /> },
            { path: '/tickets/:id?', element: <LegacyIncidentRedirect /> },
            { path: '/pipeline', element: <PipelinePage /> },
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
  ],
  {
    future: {
      v7_relativeSplatPath: true,
    },
  },
)
