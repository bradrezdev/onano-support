import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, Clock3, LayoutGrid, List, Plus, Search } from 'lucide-react'
import { useAuthStore } from '@/stores/auth'
import { canWith } from '@/lib/permissions'
import { api, ApiError } from '@/lib/api'
import { formatDistanceToNow } from 'date-fns'
import { es } from 'date-fns/locale'
import { IncidentActivityRail } from '@/components/incidents/IncidentActivityRail'

interface TicketSummary {
  id: string
  contact_id: string
  category_id: string
  assigned_to: string | null
  theme_id: string | null
  flow_id: string | null
  name: string
  status: 'open' | 'in_progress' | 'closed'
  created_at: string
  updated_at: string
  closed_at: string | null
}

interface TicketSearchHit extends TicketSummary {
  contact_email: string | null
  contact_name: string | null
  contact_country: string | null
}

const STATUS_LABEL: Record<TicketSummary['status'], string> = {
  open: 'Abierta',
  in_progress: 'En curso',
  closed: 'Cerrada',
}

const STATUS_COLOR: Record<TicketSummary['status'], string> = {
  open: 'bg-emerald-50 text-emerald-800',
  in_progress: 'bg-amber-50 text-amber-900',
  closed: 'bg-slate-100 text-slate-700',
}

type IncidentView = 'list' | 'grid'
const viewKey = (userId: string) => `crm:incident-view:${userId}`

function savedView(userId: string): IncidentView {
  try { return localStorage.getItem(viewKey(userId)) === 'grid' ? 'grid' : 'list' }
  catch { return 'list' }
}

function StatusTag({ status }: { status: TicketSummary['status'] }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_COLOR[status]}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {STATUS_LABEL[status]}
    </span>
  )
}

function UpdatedAt({ value }: { value: string }) {
  const date = new Date(value)
  return (
    <time dateTime={value} title={date.toLocaleString('es-MX')} className="inline-flex items-center gap-1.5 text-xs text-slate-600">
      <Clock3 size={13} aria-hidden="true" className="shrink-0" />
      {formatDistanceToNow(date, { addSuffix: true, locale: es })}
    </time>
  )
}

export default function TicketsPage() {
  const [tickets, setTickets] = useState<TicketSummary[]>([])
  const [searchHits, setSearchHits] = useState<TicketSearchHit[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const profile = useAuthStore((state) => state.profile)
  const userId = profile?.id ?? ''
  const [display, setDisplay] = useState<{ userId: string; view: IncidentView }>()
  const view = display?.userId === userId ? display.view : savedView(userId)
  const status = params.get('status')
  const statusFilter = status === 'open' || status === 'in_progress' || status === 'closed' ? status : 'all'
  const assignee = params.get('assigned_to')
  const overdue = params.get('overdue') === '1'
  const active = params.get('active') === '1'
  const hasContextFilter = Boolean(assignee || overdue || active)
  const [query, setQuery] = useState('')
  const [searchedQuery, setSearchedQuery] = useState('')
  const [searchError, setSearchError] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setError(null)
      try {
        const filters = new URLSearchParams()
        if (statusFilter !== 'all') filters.set('status', statusFilter)
        if (assignee) filters.set('assigned_to', assignee)
        if (overdue) filters.set('overdue', '1')
        if (active && statusFilter === 'all') filters.set('active', '1')
        const qs = filters.size ? `?${filters}` : ''
        const res = await api.get<{ data: TicketSummary[] }>(`/api/tickets${qs}`)
        if (!cancelled) setTickets(res.data)
      } catch (err) {
        if (!cancelled) setError((err as ApiError).message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [statusFilter, assignee, overdue, active])

  useEffect(() => {
    const q = query.trim()
    if (!q || hasContextFilter) return
    let cancelled = false
    const id = setTimeout(async () => {
      try {
        const res = await api.get<{ data: TicketSearchHit[] }>(
          `/api/tickets/search?q=${encodeURIComponent(q)}`,
        )
        if (!cancelled) {
          setSearchHits(res.data)
          setSearchError(false)
          setSearchedQuery(q)
        }
      } catch {
        if (!cancelled) {
          setSearchHits([])
          setSearchError(true)
          setSearchedQuery(q)
        }
      }
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(id)
    }
  }, [query, hasContextFilter])

  const showingHits = !hasContextFilter && query.trim().length > 0
  const pending = showingHits ? query.trim() !== searchedQuery : loading
  const visibleTickets = showingHits ? searchHits : tickets
  const contextLabel = [
    assignee === 'me' ? 'Mis incidencias' : assignee === 'none' ? 'Sin asignar' : assignee ? 'Asignación filtrada' : null,
    overdue ? 'Vencidas' : null,
    active ? 'Activas' : null,
  ].filter(Boolean).join(' · ')

  function changeView(next: IncidentView) {
    setDisplay({ userId, view: next })
    try { localStorage.setItem(viewKey(userId), next) }
    catch { /* The view still works when a browser blocks storage. */ }
  }

  function ticketSubtitle(ticket: TicketSummary) {
    if (showingHits && 'contact_name' in ticket) {
      const hit = ticket as TicketSearchHit
      return hit.contact_name ?? hit.contact_email ?? hit.contact_country ?? '—'
    }
    return ticket.assigned_to === userId ? 'Tú' : ticket.assigned_to ? 'Asignada' : 'Sin asignar'
  }

  return (
    <div className="mx-auto max-w-[96rem] space-y-5 rounded-3xl bg-[#f0f3f9] p-3 sm:space-y-6 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4 sm:items-center">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[1.75rem]">Incidencias</h1>
          <p className="mt-1 text-sm text-slate-600">Da seguimiento a los casos de soporte y a su estado.</p>
        </div>
        {canWith(profile, 'ticket.create') && (
          <Link to="/incidencias/nueva" className="btn-primary min-h-11 shrink-0 rounded-xl px-4">
            <Plus size={17} aria-hidden="true" />
            Nueva incidencia
          </Link>
        )}
      </header>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_17rem] 2xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-3">
            {!hasContextFilter && (
              <div className="relative min-w-44 flex-1">
                <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="Buscar incidencias"
                  placeholder="Buscar por nombre, email o país…"
                  className="input min-h-11 rounded-xl pl-9 shadow-none"
                />
              </div>
            )}
            {hasContextFilter && (
              <div className="flex flex-wrap items-center gap-1 text-sm text-slate-700">
                <span className="rounded-full bg-indigo-50 px-3 py-1 font-medium text-indigo-800">{contextLabel}</span>
                <Link to="/incidencias" className="btn-ghost min-h-11">Quitar filtros</Link>
              </div>
            )}
            <div role="group" aria-label="Vista de incidencias" className="inline-flex shrink-0 rounded-xl bg-slate-100 p-1">
              {([
                ['list', 'Lista', List],
                ['grid', 'Cuadrícula', LayoutGrid],
              ] as const).map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={view === id}
                  onClick={() => changeView(id)}
                  className={`btn min-h-10 rounded-lg px-2.5 text-xs sm:text-sm ${view === id ? 'bg-white text-indigo-800 shadow-sm' : 'text-slate-600 hover:text-slate-950'}`}
                >
                  <Icon size={16} aria-hidden="true" /> {label}
                </button>
              ))}
            </div>
          </div>

          {!showingHits && (
            <div role="group" aria-label="Filtrar incidencias por estado" className="flex flex-wrap items-center gap-1.5">
              {(['all', 'open', 'in_progress', 'closed'] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={statusFilter === filter}
                  onClick={() => {
                    const next = new URLSearchParams(params)
                    if (filter === 'all') next.delete('status')
                    else next.set('status', filter)
                    setParams(next)
                  }}
                  className={`btn min-h-10 rounded-full border px-3 text-xs ${statusFilter === filter ? 'border-indigo-200 bg-indigo-100 text-indigo-900' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}
                >
                  {filter === 'all' ? 'Todas' : STATUS_LABEL[filter]}
                </button>
              ))}
            </div>
          )}

          {!showingHits && error ? (
            <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p>
          ) : showingHits && !pending && searchError ? (
            <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">No se pudo buscar incidencias.</p>
          ) : pending ? (
            <p role="status" className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">Cargando incidencias…</p>
          ) : visibleTickets.length === 0 ? (
            <p role="status" className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
              {showingHits ? `Sin resultados para “${query.trim()}”.` : 'No hay incidencias con estos filtros.'}
            </p>
          ) : view === 'list' ? (
            <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="bg-white text-xs font-medium text-slate-600">
                  <tr>
                    <th scope="col" className="px-3 py-3.5 sm:px-4">Incidencia</th>
                    <th scope="col" className="px-3 py-3.5 sm:px-4">Estado</th>
                    <th scope="col" className="hidden px-4 py-3.5 md:table-cell">{showingHits ? 'Cliente' : 'Asignación'}</th>
                    <th scope="col" className="hidden px-4 py-3.5 lg:table-cell">Actualización</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 border-t border-slate-100">
                  {visibleTickets.map((ticket) => (
                    <tr key={ticket.id} className="transition-colors hover:bg-slate-50 focus-within:bg-slate-50">
                      <td className="break-words px-3 py-3.5 sm:px-4 [overflow-wrap:anywhere]">
                        <Link to={`/incidencias/${ticket.id}`} className="font-semibold text-slate-900 hover:text-indigo-800 hover:underline">{ticket.name}</Link>
                        <p className="mt-1 text-xs text-slate-600 md:hidden">{ticketSubtitle(ticket)}</p>
                        <p className="mt-1 lg:hidden"><UpdatedAt value={ticket.updated_at} /></p>
                      </td>
                      <td className="px-3 py-3.5 sm:px-4"><StatusTag status={ticket.status} /></td>
                      <td className="hidden break-words px-4 py-3.5 text-slate-600 md:table-cell [overflow-wrap:anywhere]">{ticketSubtitle(ticket)}</td>
                      <td className="hidden px-4 py-3.5 lg:table-cell"><UpdatedAt value={ticket.updated_at} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul aria-label="Cuadrícula de incidencias" className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {visibleTickets.map((ticket) => (
                <li key={ticket.id} className="min-w-0">
                  <Link
                    to={`/incidencias/${ticket.id}`}
                    className="group flex h-full min-h-36 flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 text-slate-900 transition-colors hover:border-indigo-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="break-words text-sm font-semibold group-hover:text-indigo-800 [overflow-wrap:anywhere]">{ticket.name}</h2>
                      <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 text-slate-400 group-hover:text-indigo-700" />
                    </div>
                    <p className="break-words text-sm text-slate-600 [overflow-wrap:anywhere]">{ticketSubtitle(ticket)}</p>
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
                      <StatusTag status={ticket.status} />
                      <UpdatedAt value={ticket.updated_at} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>

        <IncidentActivityRail />
      </div>
    </div>
  )
}
