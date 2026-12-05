import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { ApiError } from '@/lib/api'
import { ToastProvider } from '@/components/ui/Toast'
import type { Permission } from '@/lib/permissions'
import SupervisionPage from './SupervisionPage'

const { profile, get, patch } = vi.hoisted(() => ({
  profile: { role: 'supervisor' as const, permissions: [] as Permission[] },
  get: vi.fn(),
  patch: vi.fn(),
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: (selector: (state: { profile: typeof profile }) => unknown) => selector({ profile }),
}))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  api: { get, patch },
}))

const emptySnapshot = { data: { queue: [], escalations: [], workload: [] } }
const pendingSnapshot = { data: { ...emptySnapshot.data, escalations: [{ id: 'conversation-1', contact: { name: 'Cliente de prueba' } }] } }

function TicketDestination() {
  const { pathname, search } = useLocation()
  return <p>{pathname}{search}</p>
}

function renderSupervision(permissions: Permission[]) {
  profile.permissions = permissions
  return render(
    <MemoryRouter initialEntries={['/supervision']}>
      <Routes>
        <Route path="/supervision" element={<ToastProvider><SupervisionPage /></ToastProvider>} />
        <Route path="/incidencias" element={<TicketDestination />} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  get.mockReset().mockResolvedValue(emptySnapshot)
  patch.mockReset()
})
get.mockResolvedValue(emptySnapshot)

describe('SupervisionPage — incidencias vencidas', () => {
  it('opens the shared incidents list with only the overdue filter', async () => {
    renderSupervision(['conversation.reassign', 'ticket.read'])
    fireEvent.click(await screen.findByRole('link', { name: 'Incidencias vencidas' }))
    expect(screen.getByText('/incidencias?overdue=1')).toBeTruthy()
  })

  it('omits the shortcut if the role cannot read incidents', async () => {
    renderSupervision(['conversation.reassign'])
    await screen.findByText('Carga por agente')
    expect(screen.queryByRole('link', { name: 'Incidencias vencidas' })).toBeNull()
  })
})

describe('SupervisionPage — confirmación al resolver una solicitud', () => {
  it('reports success only after the request completes and refreshes the pending list', async () => {
    get.mockResolvedValueOnce(pendingSnapshot)
    patch.mockResolvedValueOnce({})
    renderSupervision(['conversation.reassign'])
    fireEvent.click(await screen.findByRole('button', { name: 'Resolver solicitud' }))
    await screen.findByText('Sin solicitudes pendientes.')
    expect(patch).toHaveBeenCalledWith('/api/supervision', { conversation_id: 'conversation-1', action: 'resolve_escalation' })
    expect(screen.getByRole('status').textContent).toBe('Solicitud resuelta.')
  })

  it('reports information instead of success when another supervisor already resolved it', async () => {
    get.mockResolvedValueOnce(pendingSnapshot)
    patch.mockRejectedValueOnce(new ApiError(409, 'escalation_resolved', 'Solicitud resuelta'))
    renderSupervision(['conversation.reassign'])
    fireEvent.click(await screen.findByRole('button', { name: 'Resolver solicitud' }))
    await screen.findByText('Sin solicitudes pendientes.')
    expect(screen.getByRole('status').textContent).toBe('Otra persona ya atendió esta solicitud.')
    expect(screen.getByRole('alert').textContent).toBe('')
  })

  it('reports an error and keeps the request available to retry', async () => {
    get.mockResolvedValueOnce(pendingSnapshot)
    patch.mockRejectedValueOnce(new ApiError(500, 'unexpected', 'unexpected'))
    renderSupervision(['conversation.reassign'])
    fireEvent.click(await screen.findByRole('button', { name: 'Resolver solicitud' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('No se pudo resolver la solicitud. Intenta de nuevo.')
    })
    expect((screen.getByRole('button', { name: 'Resolver solicitud' }) as HTMLButtonElement).disabled).toBe(false)
  })
})
