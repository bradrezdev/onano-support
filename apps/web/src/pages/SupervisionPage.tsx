import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton'
import { useToast } from '@/components/ui/Toast'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CircleAlert, Clock, Headset, Users } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'

interface WorkItem {
  id: string
  contact_id: string
  assigned_agent_id?: string | null
  escalated_by_id?: string | null
  escalated_to_id?: string | null
  escalated_at?: string | null
  unread_count: number
  contact: { id: string; name: string | null; whatsapp_number: string } | null
  assignee?: { id: string; display_name: string | null; role_key: string | null } | null
  requested_by?: { id: string; display_name: string | null; role_key: string | null } | null
  requested_to?: { id: string; display_name: string | null; role_key: string | null } | null
}
interface Snapshot {
  queue: WorkItem[]
  escalations: WorkItem[]
  active?: WorkItem[]
  workload: { agent: { id: string; display_name: string | null; role_key: string | null }; open_count: number }[]
}

export default function SupervisionPage() {
  const toast = useToast()
  const profile = useAuthStore((s) => s.profile)
  const canReadTickets = canWith(profile, 'ticket.read')
  const [data, setData] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  async function load() {
    try {
      const response = await api.get<{ data: Snapshot }>('/api/supervision')
      setData(response.data)
      setError(null)
    } catch (err) { setError((err as ApiError).message) }
  }
  useEffect(() => { void load() }, [])
  useLiveRefresh(load, { intervalMs: 10000 })

  async function resolve(id: string) {
    setBusy(id)
    try {
      await api.patch('/api/supervision', { conversation_id: id, action: 'resolve_escalation' })
      toast('Solicitud resuelta.', 'success')
      await load()
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'escalation_resolved') {
        toast('Otra persona ya atendió esta solicitud.', 'info')
        await load()
      } else {
        toast('No se pudo resolver la solicitud. Intenta de nuevo.', 'error')
      }
    } finally {
      setBusy(null)
    }
  }

  if (!data && !error) return <LoadingSkeleton label="Cargando supervisión…" />
  return <div className="space-y-5">
    <header className="rounded-2xl bg-white p-5">
      <h1 className="text-2xl font-semibold text-slate-900">Supervisión</h1>
      <p className="mt-1 text-sm text-slate-500">Revisa conversaciones disponibles, solicitudes de apoyo y carga del equipo.</p>
    </header>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {data && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Summary icon={Headset} label="Conversaciones sin asignar" value={data.queue.length} />
        <Summary icon={CircleAlert} label="Solicitudes de apoyo" value={data.escalations.length} />
        <Summary icon={Users} label="Agentes con trabajo activo" value={data.workload.length} />
        {canReadTickets && (
          <Link to="/incidencias?overdue=1" className="flex min-h-11 items-center gap-3 rounded-2xl bg-white p-4 hover:bg-slate-50">
            <span className="rounded-xl bg-amber-50 p-2 text-amber-700"><Clock size={18} /></span>
            <span className="flex-1 text-sm font-semibold text-slate-900">Incidencias vencidas</span>
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        )}
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <section className="rounded-2xl bg-white p-4">
          <h2 className="mb-3 font-semibold text-slate-900">Solicitudes de apoyo</h2>
          {!data.escalations.length ? <Empty>Sin solicitudes pendientes.</Empty> : <ul className="divide-y divide-slate-100">{data.escalations.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0"><p className="truncate font-medium text-slate-900">{item.contact?.name ?? item.contact?.whatsapp_number ?? 'Cliente'}</p><p className="text-xs text-slate-500">{item.requested_by?.display_name ?? 'Soporte'} solicita apoyo · asignada a {item.requested_to?.display_name ?? item.assignee?.display_name ?? 'equipo'}</p></div>
            <div className="flex gap-2"><Link className="btn-ghost min-h-11" to={`/inbox/${item.id}`}>Abrir chat</Link><button className="btn-primary min-h-11" disabled={busy === item.id} onClick={() => void resolve(item.id)}>{busy === item.id ? 'Guardando…' : 'Resolver solicitud'}</button></div>
          </li>)}</ul>}
        </section>
        <section className="rounded-2xl bg-white p-4">
          <h2 className="mb-3 font-semibold text-slate-900">Cola de conversaciones</h2>
          {!data.queue.length ? <Empty>La cola está al día.</Empty> : <ul className="divide-y divide-slate-100">{data.queue.map((item) => <li key={item.id} className="flex items-center justify-between gap-3 py-3"><div className="min-w-0"><p className="truncate font-medium text-slate-900">{item.contact?.name ?? item.contact?.whatsapp_number ?? 'Cliente'}</p><p className="text-xs text-slate-500">{item.unread_count ? `${item.unread_count} mensajes sin leer` : 'Sin asignar'}</p></div><Link className="btn-ghost min-h-11" to={`/inbox/${item.id}`}>Asignar <ArrowRight size={15}/></Link></li>)}</ul>}
        </section>
      </div>
      <section className="rounded-2xl bg-white p-4">
        <h2 className="mb-3 font-semibold text-slate-900">Carga por agente</h2>
        {!data.workload.length ? <Empty>No hay conversaciones activas asignadas.</Empty> : <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{data.workload.map(({agent, open_count}) => <li key={agent.id} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3"><span className="truncate font-medium text-slate-800">{agent.display_name ?? 'Agente'}</span><span className="ml-3 rounded-full bg-white px-2 py-1 text-sm text-slate-600">{open_count}</span></li>)}</ul>}
      </section>
      {!!data.active?.length && (
        <section className="rounded-2xl bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-semibold text-slate-900">Atenciones asignadas recientes</h2>
            <Link to="/inbox" className="btn-ghost min-h-11">Ver bandeja</Link>
          </div>
          <ul className="divide-y divide-slate-100">
            {data.active.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">{item.contact?.name ?? item.contact?.whatsapp_number ?? 'Cliente'}</p>
                  <p className="text-xs text-slate-500">Responsable: {item.assignee?.display_name ?? 'Agente'}</p>
                </div>
                <Link to={`/inbox/${item.id}`} className="btn-ghost min-h-11">Abrir atención</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>}
  </div>
}
function Summary({icon: Icon,label,value}:{icon:typeof Users;label:string;value:number}) { return <div className="flex items-center gap-3 rounded-2xl bg-white p-4"><span className="rounded-xl bg-[#062a63]/10 p-2 text-[#062a63]"><Icon size={18}/></span><div><p className="text-2xl font-semibold">{value}</p><p className="text-xs text-slate-500">{label}</p></div></div> }
function Empty({children}:{children:React.ReactNode}) { return <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">{children}</p> }
