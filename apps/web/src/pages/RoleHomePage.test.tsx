import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Permission, Role } from '@/lib/permissions'
import { api } from '@/lib/api'
import { Sidebar } from '@/components/layout/Sidebar'
import RoleHomePage from './RoleHomePage'

const { state } = vi.hoisted(() => ({
  state: { profile: { role: 'soporte' as Role, role_key: 'soporte', permissions: [] as Permission[] } },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: (selector?: (s: typeof state) => unknown) => selector ? selector(state) : state,
}))

vi.mock('@/lib/api', () => ({
  ApiError: Error,
  api: { get: vi.fn(), patch: vi.fn() },
}))

const get = vi.mocked(api.get)
const inbox = {
  unread: { count: 1, rows: [{ id: 'chat', contact_name: 'Cliente de prueba', unread_count: 1 }] },
  overdue: { count: 0, rows: [] },
  mine: { count: 1, rows: [{ id: 'case', name: 'Incidencia en curso', updated_at: '2026-01-01T00:00:00Z', status: 'in_progress' }] },
}
const team = { queue: [], escalations: [], workload: [] }

function renderHome(role: Role, permissions: Permission[], roleKey = role as string) {
  state.profile = { role, role_key: roleKey, permissions }
  get.mockImplementation((path) => Promise.resolve({
    data: path === '/api/dashboard' ? inbox : path === '/api/supervision' ? team : { supervisors: 2, support: 5 },
  }))
  return render(<MemoryRouter><Sidebar /><RoleHomePage /></MemoryRouter>)
}

afterEach(() => { cleanup(); get.mockReset() })

describe('Inicio por rol', () => {
  it('enfoca a Soporte en conversaciones sin leer y sus incidencias activas', async () => {
    renderHome('soporte', ['ticket.read', 'conversation.read'])
    await screen.findByRole('heading', { name: 'Pendientes' })
    expect(screen.getByRole('heading', { name: 'Conversaciones sin leer' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Incidencia en curso/ }).getAttribute('href')).toBe('/incidencias/case')
    const cases = screen.getByRole('heading', { name: 'Mis incidencias' }).parentElement!
    expect(within(cases).getByRole('link').getAttribute('href')).toBe('/incidencias?assigned_to=me&active=1')
    expect(get).not.toHaveBeenCalledWith('/api/supervision')
    expect(get).not.toHaveBeenCalledWith('/api/admin/overview')
  })

  it('fusiona Supervisión con los pendientes personales y evita el menú duplicado', async () => {
    renderHome('supervisor', ['ticket.read', 'conversation.read', 'conversation.reassign'])
    await screen.findByRole('heading', { name: 'Supervisión' })
    await screen.findByRole('heading', { name: 'Carga por agente' })
    await screen.findByRole('heading', { name: 'Mi trabajo' })
    expect(screen.queryByRole('heading', { name: 'Conversaciones sin leer' })).toBeNull()
    const links = within(screen.getByRole('navigation', { name: 'Navegación principal' })).getAllByRole('link', { name: 'Supervisión' })
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('/')
  })

  it('da a Administración el resumen de cuentas y el acceso a Supervisión sin cargar colas en el inicio', async () => {
    renderHome('admin', ['admin.viewAccounts', 'admin.manageRoles', 'conversation.reassign'])
    await screen.findByText('Supervisores activos')
    expect(screen.getByText('Agentes de soporte activos')).toBeTruthy()
    expect(screen.getByRole('link', { name: /ver supervisión/i }).getAttribute('href')).toBe('/supervision')
    expect(get).toHaveBeenCalledWith('/api/admin/overview')
    expect(get).not.toHaveBeenCalledWith('/api/supervision')
    expect(get).not.toHaveBeenCalledWith('/api/dashboard')
  })

  it('mantiene control por permisos aunque el rol se llame admin o supervisor', async () => {
    const { rerender } = renderHome('admin', ['ticket.read'])
    await screen.findByRole('heading', { name: 'Administración' })
    expect(get).not.toHaveBeenCalledWith('/api/admin/overview')
    state.profile = { role: 'supervisor', role_key: 'supervisor', permissions: ['ticket.read'] }
    rerender(<MemoryRouter><Sidebar /><RoleHomePage /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Supervisión' })).toBeTruthy()
    expect(get).not.toHaveBeenCalledWith('/api/supervision')
  })

  it('no confunde un rol personalizado con su rol legado', () => {
    renderHome('admin', ['ticket.read'], 'operaciones')
    expect(screen.getByRole('heading', { name: 'Inicio' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Administración' })).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})
