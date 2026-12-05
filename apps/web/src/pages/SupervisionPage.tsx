import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CircleAlert, Clock, Headset } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'
import DashboardPage from './DashboardPage'

interface TeamMember {
  id: string
  display_name: string | null
}
interface WorkItem {
  id: string
  unread_count: number
  contact: { name: string | null; whatsapp_number: string } | null
  requested_by?: TeamMember | null
  requested_to?: TeamMember | null
}
interface Snapshot {
  queue: WorkItem[]
  escalations: WorkItem[]
  workload: { agent: TeamMember; open_count: number }[]
  totals?: { queue: number; escalations: number; assigned: number }
}

export default function SupervisionPage({ personal = false }: { personal?: boolean }) {
  const profile = useAuthStore((s) => s.profile)
  const canReadTickets = canWith(profile, 'ticket.read')
  const canRunTeam = canWith(profile, 'conversation.reassign')

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4">
      <header className="card p-5 sm:p-6">
        <h1 className="text-2xl font-semibold text-slate-900">Supervisión</h1>
        <p className="mt-1 text-sm text-slate-500">Atiende las solicitudes del equipo y distribuye las conversaciones pendientes.</p>
      </header>
      {canRunTeam ? <TeamOperations canReadTickets={canReadTickets} /> : canReadTickets && <OverdueLink />}
      {personal && canReadTickets && (canWith(profile, 'conversation.read')
        ? <DashboardPage personal />
        : <Link to="/incidencias?assigned_to=me&active=1" className="btn-ghost min-h-11">Mis incidencias</Link>)}
    </div>
  )
}

function TeamOperations({ canReadTickets }: { canReadTickets: boolean }) {
  const [data, setData] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  async function load() {
    try {
      const response = await api.get<{ data: Snapshot }>('/api/supervision')
      setData(response.data)
      setError(null)
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) setData(null)
      setError('No se pudo actualizar la vista del equipo.')
    }
  }
  useEffect(() => { void load() }, [])
  useLiveRefresh(load, { intervalMs: 10000 })

  async function resolve(id: string) {
    if (busy) return
    setBusy(id)
    setActionError(null)
    try {
      await api.patch('/api/supervision', { conversation_id: id, action: 'resolve_escalation' })
      setData((previous) => previous ? {
        ...previous, escalations: previous.escalations.filter((item) => item.id !== id),
      } : previous)
      await load()
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await load()
        setActionError('Otra persona ya atendió esta solicitud.')
      } else {
        setActionError('No se pudo resolver la solicitud.')
      }
    } finally {
      setBusy(null)
    }
  }

  const queueCount = data?.totals?.queue ?? data?.queue.length ?? 0
  const supportCount = data?.totals?.escalations ?? data?.escalations.length ?? 0
  const sampleSize = data?.workload.reduce((sum, row) => sum + row.open_count, 0) ?? 0

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        {data && <>
          <a href="#solicitudes" className="card flex min-h-14 items-center gap-3 p-3 hover:bg-slate-50">
            <CircleAlert className="shrink-0 text-amber-700" size={18} aria-hidden="true" />
            <span className="flex-1 text-sm font-semibold">Solicitudes de apoyo</span>
            <span className="tabular-nums text-slate-600">{supportCount}</span>
          </a>
          <a href="#cola" className="card flex min-h-14 items-center gap-3 p-3 hover:bg-slate-50">
            <Headset className="shrink-0 text-brand-700" size={18} aria-hidden="true" />
            <span className="flex-1 text-sm font-semibold">Conversaciones sin asignar</span>
            <span className="tabular-nums text-slate-600">{queueCount}</span>
          </a>
        </>}
        {canReadTickets && <OverdueLink />}
      </div>
      {!data && !error && <p role="status" className="card p-4 text-sm text-slate-500">Cargando actividad del equipo…</p>}
      {error && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800">
        {error} <button onClick={() => void load()} type="button" className="btn-ghost min-h-11">Reintentar</button>
      </div>}
      {data && <>
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <section id="solicitudes" className="card min-w-0 p-4">
            <h2 className="font-semibold text-slate-900">Solicitudes de apoyo</h2>
            {supportCount > data.escalations.length && <p className="mt-1 text-xs text-slate-500">Se muestran las {data.escalations.length} más antiguas.</p>}
            {actionError && <p role="status" className="mt-2 text-sm text-amber-800">{actionError}</p>}
            {!data.escalations.length ? <Empty>No hay solicitudes pendientes.</Empty> : (
              <ul className="mt-2 divide-y divide-slate-100">
                {data.escalations.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-slate-900">{contactName(item)}</p>
                      <p className="text-xs text-slate-500">{item.requested_by?.display_name ?? 'Soporte'} solicitó apoyo{item.requested_to?.display_name ? ` a ${item.requested_to.display_name}` : ''}.</p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <Link className="btn-ghost min-h-11" to={`/inbox/${item.id}`}>Abrir chat</Link>
                      <button className="btn-primary min-h-11" type="button" disabled={busy !== null} onClick={() => void resolve(item.id)}>{busy === item.id ? 'Guardando…' : 'Resolver'}</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section id="cola" className="card min-w-0 p-4">
            <h2 className="font-semibold text-slate-900">Cola de conversaciones</h2>
            {queueCount > data.queue.length && <p className="mt-1 text-xs text-slate-500">Se muestran las {data.queue.length} con actividad más reciente.</p>}
            {!data.queue.length ? <Empty>No hay conversaciones sin asignar.</Empty> : (
              <ul className="mt-2 divide-y divide-slate-100">
                {data.queue.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-slate-900">{contactName(item)}</p>
                      {item.unread_count > 0 && <p className="text-xs text-slate-500">{item.unread_count} sin leer</p>}
                    </div>
                    <Link className="btn-ghost min-h-11 shrink-0" to={`/inbox/${item.id}`}>Asignar <ArrowRight size={15} aria-hidden="true" /></Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <section className="card p-4">
          <h2 className="font-semibold text-slate-900">Carga por agente</h2>
          <p className="mt-1 text-xs text-slate-500">Conversaciones activas asignadas.{(data.totals?.assigned ?? 0) > sampleSize ? ` Datos parciales: ${sampleSize} de ${data.totals?.assigned} conversaciones.` : ''}</p>
          {!data.workload.length ? <Empty>No hay conversaciones activas asignadas.</Empty> : (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.workload.map(({ agent, open_count }) => <li key={agent.id} className="flex min-w-0 items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-sm">
                <span className="truncate font-medium text-slate-800">{agent.display_name ?? 'Agente'}</span>
                <span className="rounded-full bg-white px-2 py-1 tabular-nums text-slate-700">{open_count}</span>
              </li>)}
            </ul>
          )}
        </section>
      </>}
    </>
  )
}

function OverdueLink() {
  return <Link to="/incidencias?overdue=1" className="card flex min-h-14 items-center gap-3 p-3 hover:bg-slate-50">
    <Clock size={18} className="shrink-0 text-red-700" aria-hidden="true" />
    <span className="flex-1 text-sm font-semibold">Incidencias vencidas</span>
    <ArrowRight size={16} aria-hidden="true" />
  </Link>
}

function contactName(item: WorkItem) {
  return item.contact?.name ?? item.contact?.whatsapp_number ?? 'Cliente'
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 text-sm text-slate-500">{children}</p>
}
