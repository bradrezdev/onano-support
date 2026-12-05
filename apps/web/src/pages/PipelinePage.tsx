import { useToast } from '@/components/ui/Toast'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { GripVertical, Inbox } from 'lucide-react'
import clsx from 'clsx'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'
import { api, ApiError } from '@/lib/api'
import type { ThemeWithFlows } from '@/lib/themes'

interface Ticket {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  theme_id: string | null
  flow_id: string | null
  assigned_to: string | null
  contact_id: string
  updated_at: string
}

export default function PipelinePage() {
  const toast = useToast()
  const moving = useRef(false)
  const profile = useAuthStore((s) => s.profile)
  const canEdit = canWith(profile, 'theme.create')
  const canMove = canWith(profile, 'ticket.moveFlow')

  const [themes, setThemes] = useState<ThemeWithFlows[]>([])
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [activeTicket, setActiveTicket] = useState<Ticket | null>(null)

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const [themesRes, ticketsRes] = await Promise.all([
        api.get<{ data: ThemeWithFlows[] }>('/api/themes'),
        api.get<{ data: Ticket[] }>('/api/tickets?active=1&limit=100'),
      ])
      setThemes(themesRes.data)
      setTickets(ticketsRes.data.filter((t) => t.theme_id !== null))
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  )

  function handleDragStart(event: DragStartEvent) {
    const ticket = tickets.find((t) => t.id === event.active.id)
    if (ticket) setActiveTicket(ticket)
  }

  async function handleDragEnd(event: DragEndEvent) {
    setActiveTicket(null)
    const { active, over } = event
    if (!over) return
    const ticketId = String(active.id)
    const overId = String(over.id)
    if (overId === 'unassigned') {
      await moveTicketTo(ticketId, null)
      return
    }
    // overId = `${themeId}::${flowId}`
    const flowId = overId.split('::')[1] ?? null
    await moveTicketTo(ticketId, flowId)
  }

  async function moveTicketTo(ticketId: string, flowId: string | null) {
    const before = tickets.find((t) => t.id === ticketId)
    if (!before || before.flow_id === flowId || moving.current) return
    moving.current = true
    setTickets((prev) =>
      prev.map((t) => (t.id === ticketId ? { ...t, flow_id: flowId } : t)),
    )
    try {
      await api.post(`/api/tickets/${ticketId}/flow`, { flow_id: flowId })
      const stage = themes.find((theme) => theme.id === before.theme_id)?.flows.find((flow) => flow.id === flowId)
      toast(stage ? `Incidencia movida a ${stage.name}.` : 'Etapa de la incidencia actualizada.', 'success')
    } catch {
      setTickets((previous) =>
        previous.map((ticket) => ticket.id === ticketId ? { ...ticket, flow_id: before.flow_id } : ticket),
      )
      toast('No se pudo confirmar el movimiento de la incidencia.', 'error')
      await load()
    } finally {
      moving.current = false
    }
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Flujos de trabajo</h1>
        <p className="mt-1 text-sm text-slate-500">
          {canMove
            ? 'Usa el control Mover de una incidencia para llevarla a otra etapa.'
            : 'Vista de solo lectura.'}
        </p>
      </header>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="card p-6 text-sm text-slate-500">Cargando…</div>
      ) : themes.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 p-8 text-center text-sm text-slate-500">
          <Inbox size={32} className="text-slate-300" />
          <p>No hay proyectos. Crea al menos uno en Proyectos.</p>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <div className="space-y-4">
            {themes.map((theme) => (
              <ThemeRow
                key={theme.id}
                theme={theme}
                tickets={tickets.filter(
                  (t) => t.theme_id === theme.id || (!t.flow_id && t.theme_id === null),
                )}
                canEdit={canEdit}
                canMove={canMove}
              />
            ))}
          </div>
          <DragOverlay>
            {activeTicket ? (
              <div className="card rotate-1 cursor-grabbing p-3 text-sm shadow-lg">
                <div className="font-medium text-slate-900">
                  {activeTicket.name}
                </div>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}
    </div>
  )
}

function ThemeRow({
  theme,
  tickets,
  canMove,
  canEdit,
}: {
  theme: ThemeWithFlows
  canEdit: boolean
  tickets: Ticket[]
  canMove: boolean
}) {
  const themeTickets = tickets.filter((t) => t.theme_id === theme.id)

  return (
    <section className="min-w-0 rounded-2xl bg-white p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span
          className="inline-block h-3 w-3 rounded-full border border-slate-200"
          style={{ backgroundColor: theme.color }}
          aria-hidden
        />
        <h2 className="text-lg font-medium text-slate-900">{theme.name}</h2>
        <span className="text-xs text-slate-400">
          {themeTickets.length} incidencia{themeTickets.length === 1 ? '' : 's'}
        </span>
        {canEdit && <Link
          to={`/themes/${theme.id}`}
          className="text-xs text-indigo-600 hover:text-indigo-700"
        >
          Editar etapas
        </Link>}
      </div>

      <div className="grid gap-3 overflow-x-auto pb-2" style={{ gridTemplateColumns: `repeat(${theme.flows.length}, minmax(220px, 1fr))` }}>
        {theme.flows.map((flow) => {
          const flowTickets = themeTickets.filter((t) => t.flow_id === flow.id)
          return (
            <FlowColumn
              key={flow.id}
              themeId={theme.id}
              flowId={flow.id}
              flowName={flow.name}
              isTerminal={flow.is_terminal}
              tickets={flowTickets}
              canMove={canMove}
            />
          )
        })}
        {theme.flows.length === 0 && (
          <div className="card p-4 text-sm text-slate-500">
            Este proyecto aún no tiene fases.
          </div>
        )}
      </div>
    </section>
  )
}

function FlowColumn({
  themeId,
  flowId,
  flowName,
  isTerminal,
  tickets,
  canMove,
}: {
  themeId: string
  flowId: string
  flowName: string
  isTerminal: boolean
  tickets: Ticket[]
  canMove: boolean
}) {
  const columnId = `${themeId}::${flowId}`
  const { setNodeRef, isOver } = useDroppable({ id: columnId })

  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label={flowName}
      className={clsx(
        'card flex min-h-[200px] flex-col p-3 transition-colors',
        isOver && 'bg-indigo-50 ring-2 ring-indigo-300',
        isTerminal && 'bg-emerald-50/40',
      )}
    >
      <div className="mb-2 flex items-center justify-between text-xs">
        <span
          className={clsx(
            'font-semibold uppercase tracking-wide',
            isTerminal ? 'text-emerald-700' : 'text-slate-600',
          )}
        >
          {flowName}
          {isTerminal && ' ✓'}
        </span>
        <span className="text-slate-400">{tickets.length}</span>
      </div>

      <div className="flex flex-1 flex-col gap-2">
        {tickets.map((ticket) => (
          <TicketCard key={ticket.id} ticket={ticket} canDrag={canMove} />
        ))}
        {tickets.length === 0 && (
          <div className="flex flex-1 items-center justify-center rounded-xl bg-slate-50 p-3 text-xs text-slate-400">
            Vacío
          </div>
        )}
      </div>
    </div>
  )
}

function TicketCard({
  ticket,
  canDrag,
}: {
  ticket: Ticket
  canDrag: boolean
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    isDragging,
    transform,
  } = useDraggable({
    id: ticket.id,
    disabled: !canDrag,
  })

  const style = transform
    ? {
        transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
      }
    : undefined

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={clsx(
        'card flex items-center gap-2 p-2 text-sm hover:shadow-md',
        isDragging && 'opacity-30',
      )}
    >
      {canDrag && (
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          className="grid min-h-9 min-w-9 shrink-0 cursor-grab place-items-center rounded-md text-slate-500 hover:bg-slate-50 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600 active:cursor-grabbing"
          aria-label={`Mover ${ticket.name}`}
          title="Arrastra o usa el teclado para mover la incidencia"
        >
          <GripVertical size={14} />
        </button>
      )}
      <Link to={`/incidencias/${ticket.id}`} className="flex-1 truncate rounded-md py-2 font-medium text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600">
        {ticket.name}
      </Link>
    </div>
  )
}
