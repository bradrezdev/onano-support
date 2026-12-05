import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import { api } from '@/lib/api'
import ConversationDetailPage from './ConversationDetailPage'

/**
 * La bandeja también es viva: una conversación nueva y los contadores de no
 * leídos aparecen sin recargar. El refresco pasa por la API —el navegador no
 * tiene credencial de datos— y nunca deja la lista en blanco: el chat que ya
 * se ve sigue viéndose.
 */
vi.mock('@/stores/auth', () => ({ useAuthStore: (selector: (state: { profile: null }) => unknown) => selector({ profile: null }) }))

vi.mock('react-router-dom', () => ({
  useParams: () => ({}),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  Link: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props}>{children}</a>
  ),
}))

vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(),
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() },
  ApiError: class ApiError extends Error {
    status: number
    code: string
    constructor(status: number, code: string, message: string) {
      super(message)
      this.status = status
      this.code = code
    }
  },
}))

const mockedApi = { get: vi.mocked(api.get) }

function conversacion(id: string, name: string, unread: number) {
  return {
    id,
    contact_id: `c-${id}`,
    assigned_agent_id: 'agent-1',
    status: 'open' as const,
    last_message_at: new Date().toISOString(),
    last_message_preview: 'Hola',
    unread_count: unread,
    created_at: new Date().toISOString(),
    contact: { id: `c-${id}`, whatsapp_number: '+521234567890', name },
    assignment_version: 1,
  }
}

beforeEach(() => {
  cleanup()
  mockedApi.get.mockReset()
})

/** La pestaña vuelve a la vista: el refresco ocurre de inmediato. */
async function vuelveLaVista() {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

describe('Conversaciones — la bandeja se actualiza sola', () => {
  it('una conversación nueva aparece sin recargar', async () => {
    mockedApi.get.mockResolvedValueOnce({ data: [conversacion('c-1', 'Juan', 0)] })

    render(<ConversationDetailPage />)
    await waitFor(() => expect(screen.getByText('Juan')).toBeTruthy())
    expect(screen.queryByText('María')).toBeNull()

    mockedApi.get.mockResolvedValue({
      data: [conversacion('c-2', 'María', 3), conversacion('c-1', 'Juan', 0)],
    })
    await vuelveLaVista()

    await waitFor(() => expect(screen.getByText('María')).toBeTruthy())
    // El contador de no leídos también se actualiza.
    expect(screen.getByText('3')).toBeTruthy()
  })

  it('el refresco no deja la lista en blanco', async () => {
    mockedApi.get.mockResolvedValueOnce({ data: [conversacion('c-1', 'Juan', 0)] })

    render(<ConversationDetailPage />)
    await waitFor(() => expect(screen.getByText('Juan')).toBeTruthy())

    mockedApi.get.mockResolvedValue({ data: [conversacion('c-1', 'Juan', 0)] })
    await vuelveLaVista()

    // Nunca vuelve el "Cargando…" de la carga inicial.
    await waitFor(() => expect(screen.getByText('Juan')).toBeTruthy())
    expect(screen.queryByText('Cargando conversaciones…')).toBeNull()
  })

  it('un fallo en el refresco deja la lista como estaba', async () => {
    mockedApi.get.mockResolvedValueOnce({ data: [conversacion('c-1', 'Juan', 0)] })

    render(<ConversationDetailPage />)
    await waitFor(() => expect(screen.getByText('Juan')).toBeTruthy())

    mockedApi.get.mockRejectedValue(new Error('offline'))
    await vuelveLaVista()

    expect(screen.getByText('Juan')).toBeTruthy()
    expect(screen.queryByText('Cargando conversaciones…')).toBeNull()
  })
})
