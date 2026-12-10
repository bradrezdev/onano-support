import { ChevronRight, History } from 'lucide-react'
import { Link } from 'react-router-dom'
import { previewSnippet } from '@/lib/conversations'
import { useConversationSection } from './useConversationSection'

interface ClosedThread {
  id: string
  finalized_at: string | null
  last_message_at: string | null
  last_message_preview: string | null
  assigned_agent: { display_name: string | null } | null
}

const dateTime = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' })

export function ClosedConversationHistory({ conversationId, originId }: { conversationId: string; originId: string }) {
  const history = useConversationSection<ClosedThread>({
    conversationId,
    enabled: true,
    path: `/api/conversations/${conversationId}/closed-history`,
  })

  return (
    <section aria-labelledby="historial-cerrado" className="space-y-2">
      <h3 id="historial-cerrado" className="flex items-center gap-2 text-sm font-semibold">
        <History size={16} aria-hidden="true" />
        Conversaciones cerradas
      </h3>
      {history.loading ? (
        <p className="text-sm text-slate-500">Cargando historial…</p>
      ) : history.error ? (
        <p role="status" className="text-sm text-slate-500">No se pudo cargar el historial.</p>
      ) : history.items.length === 0 ? (
        <p className="text-sm text-slate-500">No hay hilos cerrados para mostrar.</p>
      ) : (
        <ul className="space-y-1.5">
          {history.items.map((thread) => {
            const at = thread.finalized_at ?? thread.last_message_at
            const isCurrent = thread.id === conversationId
            const params = new URLSearchParams({ estado: 'cerradas' })
            if (originId && thread.id !== originId) params.set('origen', originId)
            const info = <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-800">
                  {thread.last_message_preview ? previewSnippet(thread.last_message_preview) : 'Atención cerrada'}
                </span>
                <span className="mt-0.5 block text-xs text-slate-600">
                  {thread.assigned_agent?.display_name || 'Sin responsable'}
                  {at && <> · <time dateTime={at}>{dateTime.format(new Date(at))}</time></>}
                </span>
              </span>
              {!isCurrent && <ChevronRight size={15} className="shrink-0" aria-hidden="true" />}
            </>
            return (
              <li key={thread.id}>
                {isCurrent
                  ? <div aria-current="true" className="flex items-center rounded-xl bg-cyan-50 p-2.5">{info}</div>
                  : <Link to={`/inbox/${thread.id}?${params}`}
                      className="flex min-h-11 items-center gap-1 rounded-xl bg-slate-50 p-2.5 hover:bg-cyan-50 focus-visible:outline-cyan-700">
                      {info}
                    </Link>}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
