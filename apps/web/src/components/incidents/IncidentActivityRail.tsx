import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, Check, MessageSquare, Pencil, UserRound } from 'lucide-react'
import { ApiError, apiFetch } from '@/lib/api'
import { canWith } from '@/lib/permissions'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { useAuthStore } from '@/stores/auth'

interface IncidentActivity {
  id: string
  ticket_id: string
  ticket_name: string
  actor_name: string | null
  action: string
  label: string
  created_at: string
}

const dateTime = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const visual = (action: string) => {
  if (['reply', 'replied', 'message', 'commented'].includes(action)) return { Icon: MessageSquare, color: 'bg-cyan-50 text-cyan-800' }
  if (['assigned', 'reassigned'].includes(action)) return { Icon: UserRound, color: 'bg-violet-50 text-violet-800' }
  if (action === 'closed') return { Icon: Check, color: 'bg-emerald-50 text-emerald-800' }
  return { Icon: Pencil, color: 'bg-amber-50 text-amber-800' }
}

export function IncidentActivityRail() {
  const profile = useAuthStore((s) => s.profile)
  if (!profile || !canWith(profile, 'ticket.read')) return null
  return <ActivityForViewer key={`${profile.id}:${profile.role_key}`} />
}

function ActivityForViewer() {
  const [events, setEvents] = useState<IncidentActivity[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const pending = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    try {
      const { data } = await apiFetch<{ data: IncidentActivity[] }>('/api/tickets/activity', { signal: controller.signal })
      if (!controller.signal.aborted) {
        setEvents(data)
        setError(false)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(true)
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) setEvents([])
      }
    } finally {
      if (pending.current === controller) pending.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [refresh])
  useLiveRefresh(refresh, { intervalMs: 30000 })

  return (
    <aside aria-labelledby="incident-activity-title" className="min-w-0 self-start rounded-2xl border border-slate-200/75 bg-white/90 p-4 shadow-sm xl:sticky xl:top-3">
      <h2 id="incident-activity-title" tabIndex={-1} className="scroll-mt-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
        <Activity size={16} aria-hidden="true" className="text-cyan-800" /> Actividad reciente
      </h2>
      {loading ? (
        <p role="status" className="mt-3 text-sm text-slate-500">Cargando actividad…</p>
      ) : error ? (
        <div className="mt-3 text-sm text-slate-600">
          <p role="status">No se pudo actualizar la actividad.</p>
          <button type="button" className="btn-ghost min-h-11" onClick={() => void refresh()}>Reintentar</button>
        </div>
      ) : events.length === 0 ? (
        <p role="status" className="mt-3 text-sm text-slate-500">Sin actividad reciente.</p>
      ) : null}
      {events.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-100">
          {events.map((event) => {
            const { Icon, color } = visual(event.action)
            return (
              <li key={event.id}>
                <Link to={`/incidencias/${event.ticket_id}`} className="flex min-w-0 gap-2.5 rounded-lg py-3 hover:bg-slate-50 focus-visible:outline-brand-600">
                  <span className={`grid size-8 shrink-0 place-items-center rounded-full ${color}`}>
                    <Icon size={15} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-medium text-slate-900">{event.ticket_name}</span>
                    <span className="mt-0.5 block break-words text-xs text-slate-600">
                      <span className="font-medium">{event.actor_name || 'El sistema'}</span>{' '}{event.label}
                    </span>
                    <time className="mt-1 block text-xs text-slate-500" dateTime={event.created_at}>
                      {dateTime.format(new Date(event.created_at))}
                    </time>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}
