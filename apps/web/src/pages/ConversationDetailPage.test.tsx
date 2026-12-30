import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { api, ApiError } from '@/lib/api'
import ConversationDetailPage from './ConversationDetailPage'
import type { Permission, Role } from '@/lib/permissions'

/**
 * These cases cover the conversation authorization contract:
 * - A reason is required before reassigning.
 * - Reassign sends assigned_agent_id + reason + expected_version.
 * - 409 version_conflict reloads the detail and shows a specific message.
 * - 409 assignment_changed on send keeps the draft, reloads detail, and does not append the message.
 *
 * And the evidence contract (S7, S8, S12):
 * - A 403 withdraws the cached history of the chat from the screen.
 * - The draft lives under a key that carries the agent AND the chat.
 */

let currentConversationId = 'conv-1'

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useParams: vi.fn(() => ({ id: currentConversationId })),
  Link: ({ children, to, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) => (
    <a href={to} {...props}>{children}</a>
  ),
}))

vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn(),
    patch: vi.fn(),
    post: vi.fn(),
    del: vi.fn(),
  },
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

const mockedApi = {
  get: vi.mocked(api.get),
  patch: vi.mocked(api.patch),
  post: vi.mocked(api.post),
  del: vi.mocked(api.del),
}

const adminProfile = {
  id: 'admin-1',
  role: 'admin' as const,
  role_key: 'admin',
  permissions: [
    'conversation.assign',
    'conversation.reassign',
    'ticket.reply',
  ] as const,
}

const store: { profile: { id: string; role: Role; role_key: string; permissions: readonly Permission[] } } = {
  profile: adminProfile,
}

vi.mock('@/stores/auth', () => ({
  useAuthStore: (selector: (s: typeof store) => unknown) => selector(store),
}))

const baseDetail = {
  data: {
    conversation: {
      id: 'conv-1',
      contact_id: 'contact-1',
      assigned_agent_id: 'agent-1',
      status: 'open' as const,
      last_message_at: new Date().toISOString(),
      last_message_preview: 'Hola',
      unread_count: 0,
      created_at: new Date().toISOString(),
      contact: { id: 'contact-1', whatsapp_number: '+521234567890', name: 'Juan' },
      assignment_version: 1,
    },
    messages: [
      {
        id: 'msg-1',
        conversation_id: 'conv-1',
        direction: 'in' as const,
        body: 'Hola',
        twilio_sid: null,
        twilio_status: null,
        sent_by_id: null,
        created_at: new Date().toISOString(),
      },
    ],
  },
}

const otherDetail = {
  data: {
    conversation: {
      ...baseDetail.data.conversation,
      id: 'conv-2',
      contact: { id: 'contact-2', whatsapp_number: '+521234567891', name: 'María' },
    },
    messages: [
      {
        id: 'msg-9',
        conversation_id: 'conv-2',
        direction: 'in' as const,
        body: 'Mensaje de otro cliente',
        twilio_sid: null,
        twilio_status: null,
        sent_by_id: null,
        created_at: new Date().toISOString(),
      },
    ],
  },
}

const agents = {
  data: [
    { id: 'agent-2', display_name: 'María', role: 'soporte', role_key: 'supervisor' },
    { id: 'admin-2', display_name: 'Elena', role: 'admin', role_key: 'admin' },
    { id: 'coordinator-1', display_name: 'Julia', role: 'supervisor', role_key: 'coordinacion' },
  ],
}

/**
 * The jsdom environment of this repo has no localStorage: Node's own
 * experimental `localStorage` global shadows jsdom's and answers undefined
 * without `--localstorage-file`. The browser has one; the test installs an
 * equivalent so the draft store can be observed.
 */
function installLocalStorage(): Storage {
  const map = new Map<string, string>()
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
    clear: () => {
      map.clear()
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size
    },
  } as Storage
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  return storage
}

function setupGets() {
  mockedApi.get.mockImplementation((path: string) => {
    if (path === '/api/conversations/conv-1') return Promise.resolve(baseDetail)
    if (path === '/api/conversations/conv-2') return Promise.resolve(otherDetail)
    if (path === '/api/conversations/conv-1/tickets') return Promise.resolve({ data: [] })
    if (path === '/api/conversations/conv-2/tickets') return Promise.resolve({ data: [] })
    // The detail panel reads its two sections from their own routes.
    if (path === '/api/conversations/conv-1/incidents') return Promise.resolve({ data: [] })
    if (path === '/api/conversations/conv-2/incidents') return Promise.resolve({ data: [] })
    if (path === '/api/conversations/conv-1/notes') return Promise.resolve({ data: [] })
    if (path === '/api/conversations/conv-2/notes') return Promise.resolve({ data: [] })
    if (path === '/api/users/assignable') return Promise.resolve(agents)
    return Promise.reject(new Error(`Unexpected GET ${path}`))
  })
}

beforeEach(() => {
  cleanup()
  mockedApi.get.mockReset()
  mockedApi.patch.mockReset()
  mockedApi.post.mockReset()
  mockedApi.del.mockReset()
  store.profile = adminProfile
  currentConversationId = 'conv-1'
  installLocalStorage()
  localStorage.clear()
})

async function renderLoaded() {
  setupGets()
  const view = render(<ConversationDetailPage />)
  await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Juan' })).toBeTruthy())
  return view
}

function draftBox(): HTMLTextAreaElement {
  return screen.getByPlaceholderText('Escribe tu respuesta…') as HTMLTextAreaElement
}

describe('ConversationDetailPage — send', () => {
  it('shows a specific warning on 409 assignment_changed, keeps the draft and does not append the message', async () => {
    mockedApi.post.mockRejectedValue(
      new ApiError(409, 'assignment_changed', 'El chat ya no es tuyo'),
    )

    await renderLoaded()

    const textarea = screen.getByPlaceholderText('Escribe tu respuesta…')
    fireEvent.change(textarea, { target: { value: 'Respuesta de prueba' } })

    fireEvent.click(screen.getByRole('button', { name: /enviar/i }))

    await waitFor(() =>
      expect(screen.getByText(/cambió de titular mientras redactabas/i)).toBeTruthy(),
    )

    expect((textarea as HTMLTextAreaElement).value).toBe('Respuesta de prueba')
    expect(mockedApi.get).toHaveBeenCalledWith('/api/conversations/conv-1')
    expect(screen.getAllByText('Cliente').length).toBe(1)
  })
})

describe('ConversationDetailPage — reassign', () => {
  it('does not call the API when the reason is empty and shows the reason warning', async () => {
    await renderLoaded()
    expect(mockedApi.get).not.toHaveBeenCalledWith('/api/users/assignable')
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))

    fireEvent.click(screen.getByRole('button', { name: 'Reasignar' }))
    await waitFor(() => expect((screen.getByLabelText('Reasignar conversación') as HTMLSelectElement).querySelector('option[value=agent-2]')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Reasignar conversación'), {
      target: { value: 'agent-2' },
    })

    fireEvent.click(screen.getByRole('button', { name: /transferir/i }))

    await waitFor(() =>
      expect(screen.getByText('Indica el motivo de la transferencia')).toBeTruthy(),
    )

    expect(mockedApi.patch).not.toHaveBeenCalled()
  })

  it('sends assigned_agent_id, reason and expected_version from the loaded detail', async () => {
    mockedApi.patch.mockResolvedValue({ data: {} })

    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))

    fireEvent.click(screen.getByRole('button', { name: 'Reasignar' }))
    await waitFor(() => expect((screen.getByLabelText('Reasignar conversación') as HTMLSelectElement).querySelector('option[value=agent-2]')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Reasignar conversación'), {
      target: { value: 'agent-2' },
    })
    fireEvent.change(screen.getByPlaceholderText('Motivo de la transferencia'), {
      target: { value: 'Necesito ayuda' },
    })

    fireEvent.click(screen.getByRole('button', { name: /transferir/i }))

    await waitFor(() =>
      expect(mockedApi.patch).toHaveBeenCalledWith('/api/conversations/conv-1', {
        assigned_agent_id: 'agent-2',
        reason: 'Necesito ayuda',
        expected_version: 1,
      }),
    )
  })

  it('shows a specific warning and reloads the detail on 409 version_conflict', async () => {
    mockedApi.patch.mockRejectedValue(
      new ApiError(409, 'version_conflict', 'Conflicto de versión'),
    )

    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))

    fireEvent.click(screen.getByRole('button', { name: 'Reasignar' }))
    await waitFor(() => expect((screen.getByLabelText('Reasignar conversación') as HTMLSelectElement).querySelector('option[value=agent-2]')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Reasignar conversación'), {
      target: { value: 'agent-2' },
    })
    fireEvent.change(screen.getByPlaceholderText('Motivo de la transferencia'), {
      target: { value: 'Necesito ayuda' },
    })

    fireEvent.click(screen.getByRole('button', { name: /transferir/i }))

    await waitFor(() =>
      expect(screen.getByText(/cambió mientras lo transferías/i)).toBeTruthy(),
    )

    expect(mockedApi.get).toHaveBeenCalledWith('/api/conversations/conv-1')
  })
})

describe('ConversationDetailPage — borrador aislado por (agente, chat)', () => {
  it('guarda el borrador con la clave del agente y del chat', async () => {
    await renderLoaded()

    fireEvent.change(draftBox(), { target: { value: 'Respuesta de prueba' } })

    expect(localStorage.getItem('crm:draft:admin-1:conv-1')).toBe('Respuesta de prueba')
  })

  it('el borrador sobrevive a un recarga', async () => {
    await renderLoaded()

    fireEvent.change(draftBox(), { target: { value: 'Se queda' } })

    cleanup()
    setupGets()
    render(<ConversationDetailPage />)

    await waitFor(() => expect(draftBox().value).toBe('Se queda'))
  })

  it('otro chat no muestra el borrador del chat anterior', async () => {
    const view = await renderLoaded()

    fireEvent.change(draftBox(), { target: { value: 'Secreto de conv-1' } })

    currentConversationId = 'conv-2'
    view.rerender(<ConversationDetailPage />)

    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'María' })).toBeTruthy())
    expect(draftBox().value).toBe('')
    expect(localStorage.getItem('crm:draft:admin-1:conv-1')).toBe('Secreto de conv-1')
  })

  it('otro agente en la misma máquina no ve el borrador', async () => {
    const view = await renderLoaded()

    fireEvent.change(draftBox(), { target: { value: 'Secreto de agent-1' } })

    store.profile = { ...adminProfile, id: 'agent-9' }
    view.rerender(<ConversationDetailPage />)

    await waitFor(() => expect(draftBox().value).toBe(''))
    expect(localStorage.getItem('crm:draft:admin-1:conv-1')).toBe('Secreto de agent-1')
    expect(localStorage.getItem('crm:draft:agent-9:conv-1')).toBeNull()
  })

  it('al enviar el mensaje el borrador se borra', async () => {
    mockedApi.post.mockResolvedValue({
      data: {
        id: 'msg-2',
        conversation_id: 'conv-1',
        direction: 'out',
        body: 'Respuesta de prueba',
        twilio_sid: null,
        twilio_status: null,
        sent_by_id: null,
        created_at: new Date().toISOString(),
      },
    })

    await renderLoaded()

    fireEvent.change(draftBox(), { target: { value: 'Respuesta de prueba' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar/i }))

    await waitFor(() =>
      expect(localStorage.getItem('crm:draft:admin-1:conv-1')).toBeNull(),
    )
    expect(draftBox().value).toBe('')
  })
})

describe('ConversationDetailPage — el panel de detalle', () => {
  it('se abre desde «Detalles» y vuelve al chat con el foco', async () => {
    await renderLoaded()

    const trigger = screen.getByRole('button', { name: 'Acciones de la conversación' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: /^detalles$/i }))

    // The panel is open: it offers the way back and takes the focus.
    const back = await screen.findByRole('button', { name: /volver al chat/i })
    await waitFor(() => expect(document.activeElement).toBe(back))

    fireEvent.click(back)

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /volver al chat/i })).toBeNull(),
    )
    // The focus goes back to the button that opened it.
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('el borrador sobrevive a la apertura del panel', async () => {
    await renderLoaded()

    fireEvent.change(draftBox(), { target: { value: 'Respuesta a medias' } })

    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))
    fireEvent.click(screen.getByRole('button', { name: /^detalles$/i }))
    await screen.findByRole('button', { name: /volver al chat/i })

    // The chat is not unmounted: the half-written answer is still there.
    expect(draftBox().value).toBe('Respuesta a medias')
  })
})

describe('ConversationDetailPage — 403 (ya no tienes acceso)', () => {
  it('retira el historial y el borrador de la pantalla', async () => {
    localStorage.setItem('crm:draft:admin-1:conv-1', 'Secreto del agente')
    mockedApi.get.mockImplementation((path: string) => {
      if (path === '/api/conversations/conv-1') {
        return Promise.reject(new ApiError(403, 'forbidden', 'No tienes acceso'))
      }
      return Promise.resolve({ data: [] })
    })

    render(<ConversationDetailPage />)

    await waitFor(() =>
      expect(screen.getByText(/ya no tienes acceso a esta conversación/i)).toBeTruthy(),
    )
    expect(screen.queryByText('Hola')).toBeNull()
    expect(screen.queryByPlaceholderText('Escribe tu respuesta…')).toBeNull()
    expect(localStorage.getItem('crm:draft:admin-1:conv-1')).toBeNull()
  })

  it('un 403 en un chat no impide abrir otro chat', async () => {
    mockedApi.get.mockImplementation((path: string) => {
      if (path === '/api/conversations/conv-1') {
        return Promise.reject(new ApiError(403, 'forbidden', 'No tienes acceso'))
      }
      if (path === '/api/conversations/conv-2') return Promise.resolve(otherDetail)
      return Promise.resolve({ data: [] })
    })

    const view = render(<ConversationDetailPage />)
    await waitFor(() =>
      expect(screen.getByText(/ya no tienes acceso a esta conversación/i)).toBeTruthy(),
    )

    currentConversationId = 'conv-2'
    view.rerender(<ConversationDetailPage />)

    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'María' })).toBeTruthy())
    expect(screen.queryByText(/ya no tienes acceso a esta conversación/i)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// La conversación se actualiza sola.
//
// El navegador del CRM no tiene credencial de datos: no puede suscribirse a
// los cambios de la base. La conversación se actualiza preguntando a la API,
// que además vuelve a comprobar sesión y permisos en cada pasada.
// ---------------------------------------------------------------------------

describe('ConversationDetailPage — el chat se actualiza solo', () => {
  const entrante = {
    id: 'msg-3',
    conversation_id: 'conv-1',
    direction: 'in' as const,
    body: 'Lalala',
    twilio_sid: null,
    twilio_status: null,
    sent_by_id: null,
    created_at: new Date().toISOString(),
  }

  /** El detalle entra por `?since=`; lo demás es el panel. */
  function setupGets(alRefrescar: () => Promise<unknown>) {
    mockedApi.get.mockImplementation((path: string) => {
      if (path === '/api/conversations/conv-1') return Promise.resolve(baseDetail)
      if (path.startsWith('/api/conversations/conv-1?')) return alRefrescar()
      return Promise.resolve({ data: [] })
    })
  }

  /** La pestaña vuelve a la vista: el refresco ocurre de inmediato. */
  async function vuelveLaVista() {
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }

  it('un mensaje entrante aparece sin recargar', async () => {
    setupGets(() => Promise.resolve({ data: { ...baseDetail.data, messages: [entrante] } }))

    render(<ConversationDetailPage />)
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Juan' })).toBeTruthy())
    expect(screen.queryByText('Lalala')).toBeNull()

    await vuelveLaVista()

    await waitFor(() => expect(screen.getByText('Lalala')).toBeTruthy())
  })

  it('el refresco pide solo lo que hay después del cursor', async () => {
    setupGets(() => Promise.resolve({ data: { ...baseDetail.data, messages: [] } }))

    await act(async () => { render(<ConversationDetailPage />) })
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Juan' })).toBeTruthy())

    await vuelveLaVista()

    await waitFor(() => {
      const pedidos = mockedApi.get.mock.calls.filter((c) => String(c[0]).includes('?since='))
      expect(pedidos.length).toBeGreaterThan(0)
    })

    // El cursor es el último mensaje que tiene el navegador, con un minuto de
    // solape: el estado de entrega lo cambia Twilio sin mover `created_at`.
    const ultima = baseDetail.data.messages[0]!.created_at
    const esperado = new Date(new Date(ultima).getTime() - 60_000).toISOString()
    const pedido = mockedApi.get.mock.calls.find((c) => String(c[0]).includes('?since='))![0]
    expect(pedido).toBe(`/api/conversations/conv-1?since=${encodeURIComponent(esperado)}`)
  })

  it('un 403 en el refresco retira el historial de la pantalla', async () => {
    setupGets(() => Promise.reject(new ApiError(403, 'forbidden', 'No tienes acceso')))

    render(<ConversationDetailPage />)
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Juan' })).toBeTruthy())

    await vuelveLaVista()

    await waitFor(() =>
      expect(screen.getByText(/ya no tienes acceso a esta conversación/i)).toBeTruthy(),
    )
    expect(screen.queryByText('Hola')).toBeNull()
  })

  it('un mensaje que vuelve con su estado de entrega actualizado lo trae', async () => {
    const entregado = {
      ...baseDetail.data.messages[0]!,
      twilio_sid: 'SM-1',
      twilio_status: 'delivered' as const,
    }
    setupGets(() => Promise.resolve({ data: { ...baseDetail.data, messages: [entregado] } }))

    render(<ConversationDetailPage />)
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Juan' })).toBeTruthy())

    await vuelveLaVista()

    await waitFor(() => expect(screen.getAllByText('Hola').length).toBe(1))
  })
})


describe('ConversationDetailPage — pedir apoyo como Soporte', () => {
  it('sends directly to the assigned supervisor, without offering a picker', async () => {
    store.profile = {
      id: 'agent-1', role: 'soporte', role_key: 'soporte',
      permissions: ['conversation.escalate'],
    }
    mockedApi.post.mockResolvedValue({ data: { supervisor_name: 'María' } })
    await renderLoaded()

    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))
    expect(screen.queryByRole('combobox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar apoyo' }))
    expect(mockedApi.post).toHaveBeenCalledWith('/api/conversations/conv-1/escalate', {})
    expect(mockedApi.get).not.toHaveBeenCalledWith('/api/users/assignable')
  })

  it('shows the missing supervisor error in the menu without choosing anyone else', async () => {
    store.profile = {
      id: 'agent-1', role: 'soporte', role_key: 'soporte',
      permissions: ['conversation.escalate'],
    }
    mockedApi.post.mockRejectedValue(new ApiError(409, 'supervisor_not_configured', 'No tienes un supervisor activo asignado.'))
    await renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar apoyo' }))
    expect((await screen.findByRole('alert')).textContent).toBe('No tienes un supervisor activo asignado.')
  })
})

describe('unread messages', () => {
  it('marks an opened chat read only after the last message is loaded and removes its badge', async () => {
    const last_message_at = baseDetail.data.messages[0]!.created_at
    const conversation = { ...baseDetail.data.conversation, last_message_at, unread_count: 3 }
    const loaded = { data: { ...baseDetail.data, conversation } }
    const body = { last_message_at, unread_count: 3, assignment_version: 1 }
    let wasRead = false
    setupGets()
    const fallback = mockedApi.get.getMockImplementation()!
    mockedApi.get.mockImplementation((path: string) => {
      if (path === '/api/conversations/conv-1') return Promise.resolve(loaded)
      if (path === '/api/conversations') return Promise.resolve({ data: [{ ...conversation, unread_count: wasRead ? 0 : 3 }] })
      return fallback(path)
    })
    mockedApi.post.mockImplementation(async () => {
      wasRead = true
      return { data: { updated: true } }
    })
    render(<ConversationDetailPage />)
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/api/conversations/conv-1/read', body))
    await waitFor(() => expect(screen.queryByTitle('Mensajes sin leer')).toBeNull())
  })

  it('does not clear a newer message missing from the returned thread', async () => {
    const conversation = { ...baseDetail.data.conversation, last_message_at: '2026-12-05T10:30:00Z', unread_count: 4 }
    setupGets()
    mockedApi.get.mockResolvedValueOnce({ data: { ...baseDetail.data, conversation } })
    render(<ConversationDetailPage />)
    await screen.findByRole('heading', { level: 1, name: 'Juan' })
    expect(mockedApi.post).not.toHaveBeenCalled()
  })
})

describe('ConversationDetailPage — diseño de chat', () => {
  it('el nombre abre el perfil del contacto y el botón de adjuntar conserva el selector', async () => {
    store.profile = { ...adminProfile, permissions: [...adminProfile.permissions, 'contact.read'] }
    await renderLoaded()
    const heading = screen.getByRole('heading', { name: 'Juan', level: 1 })
    expect(heading.querySelector('a')?.getAttribute('href')).toBe('/contacts/contact-1')
    const button = screen.getByRole('button', { name: 'Adjuntar imagen, video, audio o PDF' })
    const chooser = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const click = vi.spyOn(chooser, 'click').mockImplementation(() => {})
    fireEvent.click(button)
    expect(click).toHaveBeenCalledOnce()
    expect(chooser.accept).toContain('application/pdf')
    expect(screen.queryByRole('button', { name: 'Adjuntar incidencia' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de la conversación' }))
    expect(screen.getByRole('button', { name: 'Adjuntar incidencia' })).toBeTruthy()
    click.mockRestore()
  })

  it('no ofrece un enlace de perfil si el rol no puede consultar clientes', async () => {
    await renderLoaded()
    expect(screen.getByRole('heading', { name: 'Juan', level: 1 }).querySelector('a')).toBeNull()
  })
})

describe('ConversationDetailPage — adjuntos por arrastre y horas', () => {
  it('prepara el PDF sin enviar y rechaza formatos no admitidos', async () => {
    store.profile = { ...adminProfile, id: 'agent-1' }
    await renderLoaded()
    const dropZone = document.querySelector('[data-chat-drop-target]')!
    const pdf = new File(['%PDF-1.7'], 'guia.pdf', { type: 'application/pdf' })
    const dataTransfer = { types: ['Files'], files: [pdf], dropEffect: 'none' }
    fireEvent.dragEnter(dropZone, { dataTransfer })
    expect(screen.getByText('Suelta el archivo para adjuntarlo')).toBeTruthy()
    fireEvent.drop(dropZone, { dataTransfer })
    expect(screen.getByText('guia.pdf')).toBeTruthy()
    expect(mockedApi.post).not.toHaveBeenCalledWith('/api/conversations/conv-1/messages', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Quitar' }))
    expect(screen.queryByText('guia.pdf')).toBeNull()
    fireEvent.drop(dropZone, { dataTransfer: { ...dataTransfer, files: [new File(['x'], 'file.txt', { type: 'text/plain' })] } })
    expect(screen.getByText('Formato no admitido. Elige una imagen, video, audio o PDF.')).toBeTruthy()
  })

  it('no prepara archivos cuando el usuario no tiene la asignación', async () => {
    await renderLoaded()
    const dropZone = document.querySelector('[data-chat-drop-target]')!
    const dataTransfer = { types: ['Files'], files: [new File(['%PDF-1.7'], 'privado.pdf', { type: 'application/pdf' })] }
    fireEvent.dragEnter(dropZone, { dataTransfer })
    expect(screen.queryByText('Suelta el archivo para adjuntarlo')).toBeNull()
    fireEvent.drop(dropZone, { dataTransfer })
    expect(screen.queryByText('privado.pdf')).toBeNull()
  })

  it('ofrece un control de horas exactas accesible que restaura la vista', async () => {
    await renderLoaded()
    const button = screen.getByRole('button', { name: 'Mostrar horas exactas de los mensajes' })
    const viewport = document.querySelector<HTMLElement>('.chat-timestamp-viewport')!
    expect(button.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(viewport.style.getPropertyValue('--timestamp-reveal')).toBe('112px')
    fireEvent.click(button)
    expect(viewport.style.getPropertyValue('--timestamp-reveal')).toBe('0px')
  })
})
