import { useToast } from '@/components/ui/Toast'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDistanceToNow } from 'date-fns'
import { Unlink } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import type { ConversationIncident } from '@/lib/conversations'
import { useConversationSection } from './useConversationSection'

/**
 * Incidencias — the tickets linked to the chat.
 *
 * The product calls these records "tickets"; the panel calls them
 * "incidencias", which is what the operator calls them when they come from a
 * conversation. Same rows, same permissions: reading them needs
 * `ticket.read`, opening one needs `ticket.create`.
 *
 * Opening an incident is ONE request: the server writes the ticket, its
 * audit entry and the link in the same transaction. The id of the ticket
 * travels with the request and is kept between retries, so a retry returns
 * the SAME incident instead of opening a second one.
 */

interface Category {
  id: string
  parent_id: string | null
  name: string
  children: Category[]
}

interface Project {
  id: string
  name: string
  color: string
  flows: { id: string; name: string }[]
}

export interface IncidentSectionProps {
  conversationId: string
  /** The actor may read the incidents of the chat. */
  canRead: boolean
  /** The actor may open an incident. */
  canCreate: boolean
  /** The actor may detach a ticket from the chat. */
  canUnlink: boolean
  archived?: boolean
  canLinkExisting?: boolean
}

const STATUS_LABELS: Record<ConversationIncident['status'], string> = {
  open: 'Abierta',
  in_progress: 'En seguimiento',
  closed: 'Cerrada',
}

/** A uuid for the ticket. The browser has one; the fallback is for the rest. */
function newTicketId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export function IncidentSection({
  conversationId,
  canRead,
  canCreate,
  canUnlink,
  archived = false,
  canLinkExisting = canCreate,
}: IncidentSectionProps) {
  const toast = useToast()
  const section = useConversationSection<ConversationIncident>({
    conversationId,
    enabled: canRead,
    path: `/api/conversations/${conversationId}/incidents`,
  })
  const pending = useConversationSection<{ id: string; name: string }>({
    conversationId,
    enabled: canRead && (!archived || canLinkExisting),
    path: `/api/conversations/${conversationId}/pending-incidents`,
  })

  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [flowId, setFlowId] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [lookupsError, setLookupsError] = useState<string | null>(null)
  /** The id of the ticket being opened: it survives a retry. */
  const ticketIdRef = useRef(newTicketId())
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  const [linkTicketId, setLinkTicketId] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)
  const [linking, setLinking] = useState(false)

  // The form opens with the focus inside it.
  useEffect(() => {
    if (open) nameRef.current?.focus()
  }, [open])

  // The categories and the projects are only needed to open an incident, so
  // they are asked for when the form opens, not on every conversation.
  useEffect(() => {
    if (!open || categories.length > 0 || projects.length > 0) return
    void (async () => {
      try {
        const [cats, projs] = await Promise.all([
          api.get<{ data: Category[] }>('/api/categories'),
          api.get<{ data: Project[] }>('/api/themes'),
        ])
        setCategories(cats.data)
        setProjects(projs.data)
        setLookupsError(null)
      } catch {
        setLookupsError('No se pudieron cargar las categorías y los proyectos.')
      }
    })()
  }, [open, categories.length, projects.length])

  if (!canRead) return null

  const selectedProject = projects.find((p) => p.id === projectId) ?? null
  const otherPending = pending.items.filter((item) => !section.items.some(({ id }) => id === item.id))

  async function save() {
    if (!name.trim() || !categoryId || !description.trim()) return
    setSaving(true)
    setSaveError(null)
    try {
      const res = await api.post<{ data: ConversationIncident }>(
        `/api/conversations/${conversationId}/incidents`,
        {
          id: ticketIdRef.current,
          name: name.trim(),
          category_id: categoryId,
          description: description.trim(),
          theme_id: projectId || null,
          flow_id: flowId || null,
        },
      )
      section.prepend(res.data)
      toast('Incidencia creada y vinculada.', 'success')
      setName('')
      setDescription('')
      setCategoryId('')
      setProjectId('')
      setFlowId('')
      setOpen(false)
      // The focus goes back to the button that opened the form.
      addButtonRef.current?.focus()
    } catch (err) {
      // What was written stays: the incident can be retried.
      setSaveError((err as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  async function unlink(ticketId: string) {
    if (!confirm('¿Desvincular esta incidencia de la conversación? La incidencia se conservará.')) return
    setLinkError(null)
    try {
      await api.del(`/api/conversations/${conversationId}/tickets/${ticketId}`)
      section.remove(ticketId)
      toast('Vínculo eliminado. La incidencia se conserva.', 'success')
    } catch (err) {
      setLinkError((err as ApiError).message)
    }
  }

  async function linkExisting() {
    const id = linkTicketId.trim()
    if (!id) return
    setLinking(true)
    setLinkError(null)
    try {
      await api.post(`/api/conversations/${conversationId}/tickets`, { ticket_id: id, ...(archived && { from_archive: true }) })
      setLinkTicketId('')
      section.reload()
      toast(archived ? 'Conversación vinculada a la incidencia.' : 'Incidencia vinculada.', 'success')
    } catch (err) {
      setLinkError((err as ApiError).message)
    } finally {
      setLinking(false)
    }
  }

  return (
    <section aria-labelledby="incidencias" className="space-y-2">
      <header className="flex items-center justify-between gap-2">
        <h3 id="incidencias" className="font-semibold">
          Incidencias
        </h3>
        {canCreate && (
          <button
            type="button"
            ref={addButtonRef}
            data-action="crear-incidencia"
            aria-label="Añadir incidencia"
            onClick={() => {
              setSaveError(null)
              ticketIdRef.current = newTicketId()
              setOpen(true)
            }}
            className="min-h-11 rounded-lg px-2 text-sm font-semibold text-cyan-800 hover:bg-cyan-50 focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <span aria-hidden="true">+</span> Añadir
          </button>
        )}
      </header>

      {section.loading ? (
        <p className="text-sm text-slate-500">Cargando incidencias…</p>
      ) : section.error ? (
        <p className="text-sm text-red-700" role="alert">
          {section.error}
        </p>
      ) : section.items.length === 0 ? (
        <p className="text-sm text-slate-500">Sin incidencias vinculadas</p>
      ) : (
        <ul className="mt-2 space-y-3">
          {section.items.map((incident) => (
            <li key={incident.id}>
              <article className="space-y-3 rounded-2xl bg-slate-50 p-4">
                <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900">
                  {STATUS_LABELS[incident.status]}
                </span>
                <div>
                  <h4 className="font-semibold">
                    <Link
                      to={`/incidencias/${incident.id}`}
                      className="hover:underline focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:outline-none"
                    >
                      {incident.name}
                    </Link>
                  </h4>
                  {incident.description_plain && (
                    <p className="mt-1 text-sm text-slate-600">{incident.description_plain}</p>
                  )}
                </div>
                <dl className="text-sm">
                  <dt className="text-slate-600">Actualizada</dt>
                  <dd>{formatDistanceToNow(new Date(incident.updated_at), { addSuffix: true })}</dd>
                </dl>
                {canUnlink && (
                  <button
                    type="button"
                    onClick={() => void unlink(incident.id)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-red-700 focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:outline-none"
                  >
                    <Unlink size={12} />
                    Quitar de la conversación
                  </button>
                )}
              </article>
            </li>
          ))}
        </ul>
      )}

      {(!archived || canLinkExisting) && !section.loading && !section.error && otherPending.length > 0 && (
        <div className="space-y-2 pt-2">
          <p className="text-xs font-medium text-amber-800">
            {archived ? 'Vincula este hilo cerrado a una incidencia del cliente.' : otherPending.length === 1 ? 'El cliente tiene otra incidencia pendiente.' : `El cliente tiene ${otherPending.length} incidencias pendientes sin vincular.`}
          </p>
          {canLinkExisting && (
            <div className="flex items-center gap-2">
              <select
                aria-label={archived ? 'Incidencia del cliente' : 'Incidencia pendiente'}
                value={linkTicketId}
                onChange={(e) => setLinkTicketId(e.target.value)}
                className="input min-w-0 flex-1 text-xs"
              >
                <option value="">Elige una incidencia</option>
                {otherPending.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
              <button type="button" onClick={() => void linkExisting()} disabled={linking || !linkTicketId} className="btn-ghost text-xs">
                Vincular
              </button>
            </div>
          )}
          {linkError && (
            <p className="text-sm text-red-700" role="alert">
              {linkError}
            </p>
          )}
        </div>
      )}

      {archived && canLinkExisting && pending.error && (
        <p role="alert" className="text-sm text-red-700">{pending.error}</p>
      )}

      {open && canCreate && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div>
            <label htmlFor="incidencia-nombre" className="text-xs text-slate-600">
              Nombre
            </label>
            <input
              id="incidencia-nombre"
              ref={nameRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={200}
              required
              className="input mt-1 text-sm"
            />
          </div>

          <div>
            <label htmlFor="incidencia-categoria" className="text-xs text-slate-600">
              Categoría
            </label>
            {categories.length === 0 ? (
              <p className="mt-1 text-xs text-amber-700">
                {lookupsError ?? 'Cargando categorías…'}
              </p>
            ) : (
              <select
                id="incidencia-categoria"
                required
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="input mt-1 text-sm"
              >
                <option value="">— Selecciona —</option>
                {categories.map((root) => (
                  <optgroup key={root.id} label={root.name}>
                    <option value={root.id}>{root.name}</option>
                    {root.children.map((sub) => (
                      <option key={sub.id} value={sub.id}>
                        {' '}- {sub.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
          </div>

          <div>
            <label htmlFor="incidencia-proyecto" className="text-xs text-slate-600">
              Proyecto
            </label>
            <select
              id="incidencia-proyecto"
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value)
                // The phase belongs to the project: switching project clears
                // it instead of saving a pair that does not go together.
                setFlowId('')
              }}
              className="input mt-1 text-sm"
            >
              <option value="">— Sin proyecto —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-slate-500">
              Sin proyecto, el ticket no aparece en el tablero.
            </p>
          </div>

          {selectedProject && (
            <div>
              <label htmlFor="incidencia-fase" className="text-xs text-slate-600">
                Fase
              </label>
              <select
                id="incidencia-fase"
                value={flowId}
                onChange={(e) => setFlowId(e.target.value)}
                className="input mt-1 text-sm"
              >
                <option value="">— Primera fase —</option>
                {selectedProject.flows.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="incidencia-descripcion" className="text-xs text-slate-600">
              Descripción
            </label>
            <textarea
              id="incidencia-descripcion"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              maxLength={4000}
              required
              placeholder="¿Qué pasó y qué falta hacer?"
              className="input mt-1 text-sm"
            />
          </div>

          {saveError && (
            <p className="text-sm text-red-700" role="alert">
              {saveError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="btn-ghost text-sm"
              onClick={() => {
                setOpen(false)
                setSaveError(null)
                addButtonRef.current?.focus()
              }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="btn-primary text-sm"
              disabled={saving || !name.trim() || !categoryId || !description.trim()}
            >
              {saving ? 'Guardando…' : 'Guardar incidencia'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
