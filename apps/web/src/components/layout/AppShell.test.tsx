import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { CONVERSATION_READ_EVENT } from '@/lib/conversations'
import { AppShell } from './AppShell'

const { get, auth } = vi.hoisted(() => ({
  get: vi.fn(),
  auth: { profile: { id: 'agent', permissions: ['conversation.read'] } },
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: (select?: (s: typeof auth) => unknown) => select ? select(auth) : auth }))
vi.mock('@/lib/api', () => ({ api: { get } }))
vi.mock('./Topbar', () => ({ Topbar: () => null }))

afterEach(cleanup)

describe('Conversaciones menu indicator', () => {
  it('shows the dot in desktop and mobile and clears it after a read acknowledgement', async () => {
    get.mockResolvedValueOnce({ data: { has_unread: true } }).mockResolvedValueOnce({ data: { has_unread: false } })
    render(<MemoryRouter><AppShell /></MemoryRouter>)

    const links = ['Navegación principal', 'Navegación móvil'].map((name) =>
      within(screen.getByRole('navigation', { name })).getByRole('link', { name: 'Conversaciones' }),
    )
    await waitFor(() => links.forEach((link) => {
      const description = link.getAttribute('aria-describedby')
      expect(description && document.getElementById(description)?.textContent).toBe('Hay mensajes sin leer')
    }))
    await act(async () => { window.dispatchEvent(new Event(CONVERSATION_READ_EVENT)) })
    links.forEach((link) => expect(link.hasAttribute('aria-describedby')).toBe(false))
    expect(get).toHaveBeenLastCalledWith('/api/conversations/unread')
  })
})
