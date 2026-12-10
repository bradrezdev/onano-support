import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { apiFetch } from '@/lib/api'

export const MESSAGE_SEARCH_MAX_LENGTH = 120

interface SearchHit {
  id: string
  conversation_id: string
  direction: 'in' | 'out'
  created_at: string
  snippet: string
  contact_name: string | null
  whatsapp_number: string | null
}

interface ContactHit {
  id: string
  status: 'open' | 'pending' | 'closed'
  last_message_at: string | null
  finalized_at: string | null
  contact: { id: string; name: string; whatsapp_number: string }
}

interface SearchPage {
  conversations?: ContactHit[]
  items: SearchHit[]
  next_cursor: string | null
}

const dateTime = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })

/** Mounted with a fresh key for each query so old results never flash for new text. */
export function MessageSearchResults({ query, targetId, activeId, unreadOnly }: {
  query: string
  targetId: string | null
  activeId: string
  unreadOnly: boolean
}) {
  const [matches, setMatches] = useState<ContactHit[]>([])
  const [items, setItems] = useState<SearchHit[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const pending = useRef<AbortController | null>(null)

  async function load(after: string | null) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError(false)
    const params = new URLSearchParams({ q: query })
    if (after) params.set('cursor', after)
    try {
      const { data } = await apiFetch<{ data: SearchPage }>(`/api/conversations/search?${params}`, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (!after) setMatches(data.conversations ?? [])
      setItems((previous) => {
        if (!after) return data.items
        const known = new Set(previous.map((item) => item.id))
        return [...previous, ...data.items.filter((item) => !known.has(item.id))]
      })
      setCursor(data.next_cursor)
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      if (pending.current === controller) pending.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(null) }, 250)
    return () => {
      window.clearTimeout(timer)
      pending.current?.abort()
      pending.current = null
    }
  }, [query])

  return (
    <>
      {matches.length > 0 && (
        <section aria-label="Conversaciones por cliente" className="mb-3 border-b border-slate-100 pb-2">
          <h3 className="px-3 py-2 text-xs font-semibold text-slate-500">Conversaciones por cliente</h3>
          <ul>
            {matches.map((item) => {
              const closed = item.status === 'closed'
              const at = item.finalized_at ?? item.last_message_at
              const suffix = closed ? '?estado=cerradas' : unreadOnly ? '?unread=1' : ''
              return (
                <li key={item.id}>
                  <Link to={`/inbox/${item.id}${suffix}`}
                    aria-current={item.id === activeId && !targetId ? 'page' : undefined}
                    className="block rounded-xl px-3 py-2.5 hover:bg-slate-50 focus-visible:outline-brand-600"
                  >
                    <span className="block truncate text-sm font-medium text-slate-800">{item.contact.name}</span>
                    <span className="mt-0.5 block text-xs text-slate-500">
                      {closed ? 'Cerrada' : 'Abierta'} · {item.contact.whatsapp_number}
                      {at && <> · <time dateTime={at}>{dateTime.format(new Date(at))}</time></>}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <section aria-label="Resultados de mensajes">
        {items.length > 0 && <h3 className="px-3 py-2 text-xs font-semibold text-slate-500">Mensajes</h3>}
      {items.length > 0 && (
        <ul className="space-y-1">
          {items.map((item) => {
            const params = new URLSearchParams({ message: item.id })
            if (unreadOnly) params.set('unread', '1')
            const active = targetId === item.id
            return (
              <li key={item.id}>
                <Link
                  to={`/inbox/${item.conversation_id}?${params}`}
                  aria-current={active ? 'location' : undefined}
                  className={`block rounded-xl px-3 py-2.5 focus-visible:outline-brand-600 ${active ? 'bg-[#e7f2f2]' : 'hover:bg-slate-50'}`}
                >
                  <span className="block truncate text-xs font-semibold text-slate-800">
                    {item.contact_name || item.whatsapp_number || 'Sin cliente'}
                  </span>
                  <span className="mt-0.5 block break-words text-sm text-slate-700">{item.snippet}</span>
                  <span className="mt-1 flex flex-wrap gap-x-2 text-xs text-slate-500">
                    <span>{item.direction === 'in' ? 'Recibido' : 'Enviado'}</span>
                    <time dateTime={item.created_at}>{dateTime.format(new Date(item.created_at))}</time>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
      {loading && <p role="status" className="px-3 py-4 text-xs text-slate-500">Buscando mensajes…</p>}
      {!loading && error && (
        <div className="px-3 py-4 text-xs text-red-700">
          <p role="status">No se pudo buscar mensajes.</p>
          <button className="btn-ghost min-h-11" type="button" onClick={() => void load(cursor)}>Reintentar</button>
        </div>
      )}
      {!loading && !error && items.length === 0 && (
        <p role="status" className="px-3 py-4 text-xs text-slate-500">No se encontraron mensajes.</p>
      )}
      {!loading && !error && cursor && (
        <button className="btn-ghost min-h-11 w-full" type="button" onClick={() => void load(cursor)}>
          Cargar más mensajes
        </button>
      )}
      </section>
    </>
  )
}
