import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { Permission } from '@/lib/permissions'
import SupervisionPage from './SupervisionPage'

const { profile } = vi.hoisted(() => ({
  profile: { role: 'supervisor' as const, permissions: [] as Permission[] },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: (selector: (state: { profile: typeof profile }) => unknown) => selector({ profile }),
}))

vi.mock('@/lib/api', () => ({
  api: { get: vi.fn().mockResolvedValue({ data: { queue: [], escalations: [], workload: [] } }) },
}))

function TicketDestination() {
  const { pathname, search } = useLocation()
  return <p>{pathname}{search}</p>
}

function renderSupervision(permissions: Permission[]) {
  profile.permissions = permissions
  return render(
    <MemoryRouter initialEntries={['/supervision']}>
      <Routes>
        <Route path="/supervision" element={<SupervisionPage />} />
        <Route path="/incidencias" element={<TicketDestination />} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(cleanup)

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
