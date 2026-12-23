import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Inbox,
  AlertTriangle,
  UserPlus,
  MessageSquare,
  ChevronRight,
  Plus,
} from 'lucide-react'
import clsx from 'clsx'
import { formatDistanceToNow } from 'date-fns'
import { es } from 'date-fns/locale'
import { api, ApiError } from '@/lib/api'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'

interface TicketSummary {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  updated_at: string
  due_at: string | null
  contact_name: string | null
}

interface ConversationSummary {
  id: string
  contact_name: string | null
  last_message_at: string | null
  unread_count: number
}

interface InboxBucket {
  mine: { count: number; rows: TicketSummary[] }
  overdue: { count: number; rows: TicketSummary[] }
  unassigned: { count: number; rows: TicketSummary[] }
  unread: { count: number; rows: ConversationSummary[] }
}

/**
 * "Mi bandeja" (D1, recommendation 8).
 *
 * A dashboard has to answer "what do I do now". Four tiles, each linking to
 * the list behind it, no decorative gauges. A tile showing zero collapses —
 * an empty box is noise, an empty count is information.
 */
export default function DashboardPage() {
  const profile = useAuthStore(s => s.profile)
  const [data, setData] = useState<InboxBucket | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ data: InboxBucket }>('/api/dashboard')
      setData(res.data)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  if (loading) {
    return <LoadingSkeleton label="Cargando pendientes…" />
  }
  if (error) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
        {error}
      </div>
    )
  }
  if (!data) return null

  const hasWork = Object.values(data).some(({ count }) => count > 0)
  const overdueIds = new Set(data.overdue.rows.map(({ id }) => id))
  const current = data.mine.rows.filter(({ id }) => !overdueIds.has(id))

  return (
    <div className="mx-auto max-w-3xl space-y-7">
      <header>
        <h1 className="text-2xl font-semibold text-slate-900">Pendientes</h1>
        <p className="mt-1 text-sm text-slate-500">Tu atención de hoy, primero lo que requiere respuesta.</p>
      </header>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Link to="/inbox" className="btn-primary min-h-12"><MessageSquare size={18} aria-hidden="true" /> Abrir conversaciones</Link>
        {canWith(profile, 'ticket.create') && <Link to="/incidencias/nueva" className="btn-ghost min-h-12 border border-slate-200 bg-white"><Plus size={18} aria-hidden="true" /> Nueva incidencia</Link>}
      </div>

      {data.unread.count > 0 && (
        <Section title="Conversaciones sin leer" count={data.unread.count} icon={MessageSquare} tone="violet" to="/inbox?unread=1">
          {data.unread.rows.map((c) => (
            <li key={c.id}>
              <Link
                to={`/inbox/${c.id}`}
                className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
              >
                <div className="min-w-0 flex-1">
                  <span className="truncate font-medium text-slate-900">
                    {c.contact_name ?? 'Conversación'}
                  </span>
                </div>
                <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700">
                  {c.unread_count}
                </span>
              </Link>
            </li>
          ))}
        </Section>
      )}

      {data.overdue.count > 0 && (
        <Section
          title="Incidencias vencidas"
          count={data.overdue.count}
          icon={AlertTriangle}
          tone="red"
          to="/incidencias?assigned_to=me&overdue=1&status=open"
        >
          {data.overdue.rows.map((t) => (
            <TicketRow key={t.id} ticket={t} showDue />
          ))}
        </Section>
      )}

      {data.mine.count > data.overdue.count && (
        <Section title="Mis incidencias" count={Math.max(0, data.mine.count - data.overdue.count)} icon={Inbox} to="/incidencias?assigned_to=me&status=open">
          {current.length === 0 && <li className="px-4 py-3 text-sm text-slate-500">Consulta las demás incidencias en la lista completa.</li>}
          {current.map((t) => (
            <TicketRow key={t.id} ticket={t} />
          ))}
        </Section>
      )}

      {data.unassigned.count > 0 && (
        <Section
          title="Incidencias sin asignar"
          count={data.unassigned.count}
          icon={UserPlus}
          tone="amber"
          to="/incidencias?assigned_to=none&status=open"
          hint="Disponibles para asignar."
        >
          {data.unassigned.rows.map((t) => (
            <TicketRow key={t.id} ticket={t} />
          ))}
        </Section>
      )}

      {!hasWork && (
        <div className="card p-8 text-center">
          <p className="text-sm text-slate-500">
            No hay pendientes por ahora.
          </p>
        </div>
      )}
    </div>
  )
}

const TONES = {
  brand: 'bg-brand-50 text-brand-700',
  red: 'bg-red-50 text-red-700',
  amber: 'bg-amber-50 text-amber-700',
  violet: 'bg-violet-50 text-violet-700',
} as const

type Tone = keyof typeof TONES

function Section({
  title,
  icon: Icon,
  count,
  tone = 'brand',
  to,
  hint,
  children,
}: {
  title: string
  icon: typeof Inbox
  count: number
  tone?: Tone
  to: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <span className={clsx('rounded p-1', TONES[tone])}>
            <Icon size={14} />
          </span>
          {title} <span className="rounded-full bg-[#062a63]/10 px-2 py-0.5 text-xs text-[#062a63]">{count}</span>
        </h2>
        <Link
          to={to}
          className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-brand-700"
        >
          Ver todos
          <ChevronRight size={12} />
        </Link>
      </div>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
      <ul className="ios-settings-group divide-y divide-slate-100">{children}</ul>
    </section>
  )
}

function TicketRow({ ticket, showDue }: { ticket: TicketSummary; showDue?: boolean }) {
  const overdue =
    showDue && ticket.due_at != null && new Date(ticket.due_at).getTime() < Date.now()

  return (
    <li>
      <Link
        to={`/incidencias/${ticket.id}`}
        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
      >
        <div className="min-w-0 flex-1">
          <span className="truncate font-medium text-slate-900">{ticket.name}</span>
          {ticket.contact_name && (
            <span className="ml-2 text-xs text-slate-500">{ticket.contact_name}</span>
          )}
        </div>
        {overdue && ticket.due_at && (
          <span className="shrink-0 text-xs font-medium text-red-600">
            Venció {formatDistanceToNow(new Date(ticket.due_at), { addSuffix: true, locale: es })}
          </span>
        )}
        {!overdue && (
          <span className="shrink-0 text-xs text-slate-400">
            {formatDistanceToNow(new Date(ticket.updated_at), { addSuffix: true, locale: es })}
          </span>
        )}
      </Link>
    </li>
  )
}
