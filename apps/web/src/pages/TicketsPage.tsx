import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Plus, Filter, Search } from 'lucide-react'
import { useAuthStore } from '@/stores/auth'
import { canWith } from '@/lib/permissions'
import { api, ApiError } from '@/lib/api'
import { formatDistanceToNow } from 'date-fns'
import { es } from 'date-fns/locale'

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
  open: 'bg-emerald-100 text-emerald-700',
  in_progress: 'bg-amber-100 text-amber-700',
  closed: 'bg-slate-200 text-slate-700',
}

export default function TicketsPage() {
  const [tickets, setTickets] = useState<TicketSummary[]>([])
  const [searchHits, setSearchHits] = useState<TicketSearchHit[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [params, setParams] = useSearchParams()
  const profile = useAuthStore((state) => state.profile)
  const status = params.get('status')
  const statusFilter = status === 'open' || status === 'in_progress' || status === 'closed' ? status : 'all'
  const assignee = params.get('assigned_to')
  const overdue = params.get('overdue') === '1'
  const active = params.get('active') === '1'
  const hasContextFilter = Boolean(assignee || overdue || active)
  const [query, setQuery] = useState('')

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
      setTickets(res.data)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [statusFilter, assignee, overdue, active])

  useEffect(() => {
    const q = query.trim()
    if (!q) {
      setSearchHits([])
      return
    }
    let cancelled = false
    const id = setTimeout(async () => {
      try {
        const res = await api.get<{ data: TicketSearchHit[] }>(
          `/api/tickets/search?q=${encodeURIComponent(q)}`,
        )
        if (!cancelled) setSearchHits(res.data)
      } catch {
        if (!cancelled) setSearchHits([])
      }
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(id)
    }
  }, [query])

  const showingHits = !hasContextFilter && query.trim().length > 0

  return (
    <div className="space-y-4">
      <header className="flex flex-col gap-4 rounded-2xl bg-white p-5 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Incidencias</h1>
          <p className="mt-1 text-sm text-slate-500">
            Da seguimiento a los casos de soporte y a su estado.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!hasContextFilter && <div className="relative min-w-0 flex-1">
            <Search
              size={16}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por nombre, email o país…"
              className="input pl-8"
            />
          </div>}
          {canWith(profile, 'ticket.create') && <Link to="/incidencias/nueva" className="btn-primary">
            <Plus size={16} />
            Nueva incidencia
          </Link>}
        </div>
      </header>

      {hasContextFilter && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>{[assignee === 'me' ? 'Mis incidencias' : assignee === 'none' ? 'Sin asignar' : assignee ? 'Asignación filtrada' : null, overdue ? 'Vencidas' : active ? 'Activas' : null].filter(Boolean).join(' · ')}</span>
          <Link to="/incidencias" className="btn-ghost min-h-11">Quitar filtros</Link>
        </div>
      )}
      {!showingHits && <div className="flex flex-wrap items-center gap-2">
        <Filter size={14} className="text-slate-400" />
        <span className="text-xs text-slate-500">Estado:</span>
        {(['all', 'open', 'in_progress', 'closed'] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={statusFilter === s}
            onClick={() => {
              const next = new URLSearchParams(params)
              if (s === 'all') next.delete('status')
              else next.set('status', s)
              setParams(next)
            }}
            className={
              statusFilter === s
                ? 'rounded-full bg-slate-900 px-3 py-1 text-xs font-medium text-white'
                : 'rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600 hover:bg-slate-200'
            }
          >
            {s === 'all' ? 'Todas' : STATUS_LABEL[s]}
          </button>
        ))}
      </div>}

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      {showingHits ? (
        showingHits
          ? searchHits.length === 0
            ? (
                <div className="card p-8 text-center text-sm text-slate-500">
                  Sin resultados para &ldquo;{query}&rdquo;.
                </div>
              )
            : (
                <div className="overflow-hidden rounded-2xl bg-white">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-3 py-3 sm:px-4 font-medium">Nombre</th>
                        <th className="px-3 py-3 sm:px-4 font-medium">Estado</th>
                        <th className="hidden md:table-cell px-3 py-3 sm:px-4 font-medium">Cliente</th>
                        <th className="hidden md:table-cell px-3 py-3 sm:px-4 font-medium">Actualizado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {searchHits.map((t) => (
                        <tr key={t.id} className="hover:bg-slate-50">
                          <td className="px-3 py-3 sm:px-4 font-medium text-slate-900">
                            <Link to={`/incidencias/${t.id}`} className="hover:underline">
                              {t.name}
                            </Link>
                          </td>
                          <td className="px-3 py-3 sm:px-4">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLOR[t.status]}`}
                            >
                              {STATUS_LABEL[t.status]}
                            </span>
                          </td>
                          <td className="hidden md:table-cell px-3 py-3 sm:px-4 text-slate-600">
                            {t.contact_name ?? t.contact_email ?? t.contact_country ?? '—'}
                          </td>
                          <td className="hidden md:table-cell px-3 py-3 sm:px-4 text-xs text-slate-500">
                            {formatDistanceToNow(new Date(t.updated_at), {
                              addSuffix: true, locale: es,
                            })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
          : null
      ) : loading ? (
        <div className="card p-6 text-sm text-slate-500">Cargando…</div>
      ) : tickets.length === 0 ? (
        <div className="card p-8 text-center text-sm text-slate-500">
          No hay incidencias con estos filtros.
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-3 sm:px-4 font-medium">Nombre</th>
                <th className="px-3 py-3 sm:px-4 font-medium">Estado</th>
                <th className="hidden md:table-cell px-3 py-3 sm:px-4 font-medium">Asignado</th>
                <th className="hidden md:table-cell px-3 py-3 sm:px-4 font-medium">Actualizado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {tickets.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50">
                  <td className="px-3 py-3 sm:px-4 font-medium text-slate-900">
                    <Link to={`/incidencias/${t.id}`} className="hover:underline">
                      {t.name}
                    </Link>
                  </td>
                  <td className="px-3 py-3 sm:px-4">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLOR[t.status]}`}
                    >
                      {STATUS_LABEL[t.status]}
                    </span>
                  </td>
                  <td className="hidden md:table-cell px-3 py-3 sm:px-4 text-slate-600">
                    {t.assigned_to === profile?.id && t.assigned_to ? 'Tú' : t.assigned_to ? 'Asignada' : 'Sin asignar'}
                  </td>
                  <td className="hidden md:table-cell px-3 py-3 sm:px-4 text-xs text-slate-500">
                    {formatDistanceToNow(new Date(t.updated_at), { addSuffix: true, locale: es })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
