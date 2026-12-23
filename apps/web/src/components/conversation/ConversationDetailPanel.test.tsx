import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { api, ApiError } from '@/lib/api'
import { ConversationDetailPanel } from './ConversationDetailPanel'

/**
 * El panel de detalle del chat.
 *
 * Estos casos fijan el contrato que el prompt pide:
 * - La conversación con incidencia y nota muestra las dos.
 * - La conversación vacía muestra los estados vacíos LITERALES, y sólo
 *   cuando la carga autorizada terminó.
 * - Una cuenta de sólo lectura no ve ninguna acción.
 * - Los dos botones dicen literalmente «+ Añadir».
 * - Guardar actualiza la sección y devuelve el foco al botón; si falla, lo
 *   escrito se conserva y se puede reintentar.
 * - Una nota NUNCA sale por WhatsApp.
 * - Una respuesta tardía del chat anterior no se cuela en el panel.
 */

vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    del: vi.fn(),
    patch: vi.fn(),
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
  post: vi.mocked(api.post),
  del: vi.mocked(api.del),
}

const conversation = {
  id: 'conv-1',
  contact_id: 'contact-1',
  assigned_agent_id: 'agent-1',
  status: 'open' as const,
  last_message_at: null,
  last_message_preview: null,
  unread_count: 0,
  created_at: '2026-01-01',
  contact: {
    id: 'contact-1',
    whatsapp_number: '+521234567890',
    name: 'Lucía Martínez',
    country: 'México',
  },
  assignment_version: 1,
  assigned_agent: { id: 'agent-1', display_name: 'Ana Ruiz' },
}

const incident = {
  id: 'ticket-1',
  name: 'Pedido sin guía de rastreo',
  status: 'in_progress' as const,
  assigned_to: null,
  description_plain: 'Orden ON-104582',
  updated_at: new Date().toISOString(),
}

const note = {
  id: 'note-1',
  conversation_id: 'conv-1',
  body: 'La socia prefiere recibir la guía por WhatsApp.',
  created_at: new Date().toISOString(),
  author: { id: 'agent-1', display_name: 'Ana Ruiz' },
}

const categories = {
  data: [
    {
      id: 'cat-1',
      parent_id: null,
      name: 'Envíos',
      description: null,
      children: [
        { id: 'cat-2', parent_id: 'cat-1', name: 'Rastreo', description: null, children: [] },
      ],
    },
  ],
}

const themes = { data: [] }

function setupGets(overrides: Record<string, unknown> = {}) {
  mockedApi.get.mockImplementation((path: string) => {
    if (path in overrides) return Promise.resolve(overrides[path])
    if (path.endsWith('/closed-history')) return Promise.resolve({ data: [] })
    if (path === '/api/conversations/conv-1/incidents') {
      return Promise.resolve({ data: [incident] })
    }
    if (path === '/api/conversations/conv-1/notes') {
      return Promise.resolve({ data: [note] })
    }
    if (path === '/api/categories') return Promise.resolve(categories)
    if (path === '/api/themes') return Promise.resolve(themes)
    return Promise.reject(new Error(`Unexpected GET ${path}`))
  })
}

type PanelProps = React.ComponentProps<typeof ConversationDetailPanel>

function renderPanel(props: Partial<PanelProps> = {}) {
  const all: PanelProps = {
    conversation,
    conversationId: 'conv-1',
    canReadIncidents: true,
    canCreateIncidents: true,
    canUnlinkIncidents: true,
    canReadNotes: true,
    canCreateNotes: true,
    open: false,
    onClose: vi.fn(),
    ...props,
  }
  return render(
    <MemoryRouter>
      <ConversationDetailPanel {...all} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  mockedApi.get.mockReset()
  mockedApi.post.mockReset()
  mockedApi.del.mockReset()
  setupGets()
})

// The DOM of one case must not answer the queries of the next one.
afterEach(() => {
  cleanup()
})

describe('ConversationDetailPanel — contenido', () => {
  it('muestra el contacto, el responsable, la incidencia y la nota', async () => {
    renderPanel()

    await waitFor(() => expect(screen.getByText('Lucía Martínez')).toBeTruthy())
    expect(screen.getByText('Cliente · México')).toBeTruthy()
    expect(screen.getByText('Ana Ruiz')).toBeTruthy()

    await waitFor(() => expect(screen.getByText('Pedido sin guía de rastreo')).toBeTruthy())
    expect(screen.getByText('En seguimiento')).toBeTruthy()
    expect(screen.getByText('Orden ON-104582')).toBeTruthy()

    await waitFor(() =>
      expect(screen.getByText('La socia prefiere recibir la guía por WhatsApp.')).toBeTruthy(),
    )
    expect(screen.getByText(/Ana Ruiz ·/)).toBeTruthy()
  })

  it('muestra los estados vacíos literales cuando no hay nada', async () => {
    setupGets({
      '/api/conversations/conv-1/incidents': { data: [] },
      '/api/conversations/conv-1/notes': { data: [] },
    })
    renderPanel()

    await waitFor(() => expect(screen.getByText('Sin incidencias vinculadas')).toBeTruthy())
    await waitFor(() => expect(screen.getByText('Aún no hay notas internas')).toBeTruthy())
  })

  it('no muestra el estado vacío mientras la carga sigue', async () => {
    let resolveIncidents: (v: unknown) => void = () => {}
    mockedApi.get.mockImplementation((path: string) => {
      if (path === '/api/conversations/conv-1/incidents') {
        return new Promise((resolve) => {
          resolveIncidents = resolve
        })
      }
      if (path === '/api/conversations/conv-1/notes') return Promise.resolve({ data: [] })
      return Promise.reject(new Error(`Unexpected GET ${path}`))
    })

    renderPanel()

    await waitFor(() => expect(screen.getByText('Cargando incidencias…')).toBeTruthy())
    expect(screen.queryByText('Sin incidencias vinculadas')).toBeNull()

    resolveIncidents({ data: [] })
    await waitFor(() => expect(screen.getByText('Sin incidencias vinculadas')).toBeTruthy())
  })
})

describe('ConversationDetailPanel — permisos', () => {
  it('una cuenta de sólo lectura no ve ninguna acción', async () => {
    renderPanel({
      canReadIncidents: false,
      canCreateIncidents: false,
      canReadNotes: true,
      canCreateNotes: false,
    })

    await waitFor(() =>
      expect(screen.getByText('La socia prefiere recibir la guía por WhatsApp.')).toBeTruthy(),
    )
    expect(screen.queryByLabelText('Añadir incidencia')).toBeNull()
    expect(screen.queryByLabelText('Añadir nota interna')).toBeNull()
    expect(screen.queryByText('Incidencias')).toBeNull()
  })

  it('una cuenta que puede leer pero no crear ve la lista sin el botón', async () => {
    renderPanel({ canCreateIncidents: false, canCreateNotes: false })

    await waitFor(() => expect(screen.getByText('Pedido sin guía de rastreo')).toBeTruthy())
    expect(screen.getByText('Incidencias')).toBeTruthy()
    expect(screen.queryByLabelText('Añadir incidencia')).toBeNull()
    expect(screen.queryByLabelText('Añadir nota interna')).toBeNull()
  })
})

describe('ConversationDetailPanel — los botones', () => {
  it('los dos botones muestran literalmente «+ Añadir»', async () => {
    renderPanel()

    await waitFor(() => expect(screen.getByLabelText('Añadir incidencia')).toBeTruthy())
    expect(screen.getByLabelText('Añadir incidencia').textContent).toBe('+ Añadir')
    expect(screen.getByLabelText('Añadir nota interna').textContent).toBe('+ Añadir')
  })

  it('el botón de la nota abre el formulario con el foco dentro', async () => {
    renderPanel()

    const addNote = await screen.findByLabelText('Añadir nota interna')
    fireEvent.click(addNote)

    const textarea = screen.getByLabelText('Nota interna') as HTMLTextAreaElement
    await waitFor(() => expect(document.activeElement).toBe(textarea))
  })
})

describe('ConversationDetailPanel — notas internas', () => {
  it('guardar la nota la registra, actualiza la sección y devuelve el foco al botón', async () => {
    mockedApi.post.mockResolvedValue({
      data: {
        id: 'note-2',
        conversation_id: 'conv-1',
        body: 'La guía se envía mañana',
        created_at: new Date().toISOString(),
        author: { id: 'agent-1', display_name: 'Ana Ruiz' },
      },
    })
    renderPanel()

    const addNote = await screen.findByLabelText('Añadir nota interna')
    fireEvent.click(addNote)

    const textarea = screen.getByLabelText('Nota interna') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'La guía se envía mañana' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar nota/i }))

    await waitFor(() =>
      expect(mockedApi.post).toHaveBeenCalledWith('/api/conversations/conv-1/notes', {
        body: 'La guía se envía mañana',
      }),
    )
    await waitFor(() =>
      expect(screen.getByText('La guía se envía mañana')).toBeTruthy(),
    )

    // The form is closed and the focus is back on the button that opened it.
    expect(screen.queryByLabelText('Nota interna')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(addNote))
  })

  it('una nota NUNCA se envía a WhatsApp', async () => {
    mockedApi.post.mockResolvedValue({
      data: { ...note, id: 'note-3', body: 'Anotación interna' },
    })
    renderPanel()

    fireEvent.click(await screen.findByLabelText('Añadir nota interna'))
    fireEvent.change(screen.getByLabelText('Nota interna'), {
      target: { value: 'Anotación interna' },
    })
    fireEvent.click(screen.getByRole('button', { name: /guardar nota/i }))

    await waitFor(() => expect(mockedApi.post).toHaveBeenCalled())
    const paths = mockedApi.post.mock.calls.map((c) => c[0])
    expect(paths).toEqual(['/api/conversations/conv-1/notes'])
    expect(paths.some((p) => String(p).includes('/messages'))).toBe(false)
  })

  it('si guardar falla, lo escrito se conserva y se puede reintentar', async () => {
    mockedApi.post
      .mockRejectedValueOnce(new ApiError(500, 'db_error', 'No se pudo guardar la nota'))
      .mockResolvedValueOnce({
        data: { ...note, id: 'note-4', body: 'La socia prefiere WhatsApp' },
      })
    renderPanel()

    fireEvent.click(await screen.findByLabelText('Añadir nota interna'))

    const textarea = screen.getByLabelText('Nota interna') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'La socia prefiere WhatsApp' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar nota/i }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/db_error|No se pudo guardar/i))
    // What was written stays in the box.
    expect((screen.getByLabelText('Nota interna') as HTMLTextAreaElement).value).toBe(
      'La socia prefiere WhatsApp',
    )

    fireEvent.click(screen.getByRole('button', { name: /guardar nota/i }))
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByText('La socia prefiere WhatsApp')).toBeTruthy())
  })
})

describe('ConversationDetailPanel — incidencias', () => {
  it('abrir una incidencia pide los datos y la registra al guardar', async () => {
    mockedApi.post.mockResolvedValue({
      data: { ...incident, id: 'ticket-2', name: 'Pedido sin guía' },
    })
    renderPanel()

    const addIncident = await screen.findByLabelText('Añadir incidencia')
    fireEvent.click(addIncident)

    const name = screen.getByLabelText('Nombre') as HTMLInputElement
    fireEvent.change(name, { target: { value: 'Pedido sin guía' } })

    const category = await screen.findByLabelText('Categoría')
    fireEvent.change(category, { target: { value: 'cat-1' } })

    fireEvent.change(screen.getByLabelText('Descripción'), {
      target: { value: 'La guía nunca llegó al cliente.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /guardar incidencia/i }))

    await waitFor(() => expect(mockedApi.post).toHaveBeenCalled())
    const [path, body] = mockedApi.post.mock.calls[0] as [string, Record<string, unknown>]
    expect(path).toBe('/api/conversations/conv-1/incidents')
    expect(body.name).toBe('Pedido sin guía')
    expect(body.category_id).toBe('cat-1')
    // The id travels with the request: it is what makes a retry safe.
    expect(String(body.id)).toMatch(/^[0-9a-f-]{36}$/)

    await waitFor(() => expect(screen.getByText('Pedido sin guía')).toBeTruthy())
    expect(screen.queryByLabelText('Nombre')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(addIncident))
  })

  it('si la alta falla, lo escrito se conserva', async () => {
    mockedApi.post.mockRejectedValue(
      new ApiError(500, 'db_error', 'No se pudo abrir la incidencia'),
    )
    renderPanel()

    fireEvent.click(await screen.findByLabelText('Añadir incidencia'))
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Pedido sin guía' } })
    const category = await screen.findByLabelText('Categoría')
    fireEvent.change(category, { target: { value: 'cat-1' } })
    fireEvent.change(screen.getByLabelText('Descripción'), {
      target: { value: 'La guía nunca llegó.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /guardar incidencia/i }))

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Pedido sin guía')
  })
})

describe('ConversationDetailPanel — cambio de conversación', () => {
  it('descarta la respuesta tardía del chat anterior', async () => {
    let resolveOld: (v: unknown) => void = () => {}
    mockedApi.get.mockImplementation((path: string) => {
      if (path === '/api/conversations/conv-1/incidents') {
        return new Promise((resolve) => {
          resolveOld = resolve
        })
      }
      if (path === '/api/conversations/conv-2/incidents') return Promise.resolve({ data: [] })
      if (path === '/api/conversations/conv-2/notes') return Promise.resolve({ data: [] })
      return Promise.reject(new Error(`Unexpected GET ${path}`))
    })

    const view = renderPanel()

    await waitFor(() => expect(screen.getByText('Cargando incidencias…')).toBeTruthy())

    // The operator changes chat while the first answer is still on its way.
    view.rerender(
      <MemoryRouter>
        <ConversationDetailPanel
          conversation={{ ...conversation, id: 'conv-2' }}
          conversationId="conv-2"
          canReadIncidents
          canCreateIncidents
          canUnlinkIncidents
          canReadNotes
          canCreateNotes
          open={false}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    )

    // The new chat answers first: empty.
    await waitFor(() => expect(screen.getByText('Sin incidencias vinculadas')).toBeTruthy())

    // And now the old answer arrives: it must not show up.
    resolveOld({ data: [incident] })
    await waitFor(() => expect(screen.queryByText('Pedido sin guía de rastreo')).toBeNull())
  })
})

describe('ConversationDetailPanel — móvil', () => {
  it('abierto, ofrece «Volver al chat» y lo llama al cerrarse', async () => {
    const onClose = vi.fn()
    renderPanel({ open: true, onClose })

    const back = await screen.findByRole('button', { name: /volver al chat/i })
    // The focus enters the panel when it opens.
    await waitFor(() => expect(document.activeElement).toBe(back))

    fireEvent.click(back)
    expect(onClose).toHaveBeenCalled()
  })

  it('no solicita historial, notas e incidencias hasta abrir el panel en móvil', async () => {
    const media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('matchMedia', vi.fn(() => media))
    try {
      const result = renderPanel({ open: false })
      expect(mockedApi.get).not.toHaveBeenCalled()
      result.rerender(<MemoryRouter><ConversationDetailPanel
        conversation={conversation} conversationId="conv-1" canReadIncidents canCreateIncidents
        canUnlinkIncidents canReadNotes canCreateNotes open onClose={vi.fn()} /></MemoryRouter>)
      await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/api/conversations/conv-1/notes'))
      expect(mockedApi.get).toHaveBeenCalledWith('/api/conversations/conv-1/incidents')
      expect(mockedApi.get).toHaveBeenCalledWith('/api/conversations/conv-1/closed-history')
    } finally { vi.unstubAllGlobals() }
  })

  it('cerrado, no ofrece «Volver al chat»', async () => {
    renderPanel({ open: false })
    await waitFor(() => expect(screen.getByText('Detalle del contacto')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /volver al chat/i })).toBeNull()
  })
})

describe('ConversationDetailPanel — el panel es un complement', () => {
  it('se anuncia con su título', async () => {
    renderPanel()
    const region = await screen.findByRole('complementary', { name: 'Detalle del contacto' })
    expect(within(region).getByText('Detalle del contacto')).toBeTruthy()
  })
})
