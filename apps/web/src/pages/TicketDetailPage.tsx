import { useToast } from '@/components/ui/Toast'
import { useEffect, useRef, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, Calendar, Check, Download, Eye, Inbox, Paperclip, RotateCcw, Send } from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { es } from 'date-fns/locale'
import clsx from 'clsx'
import { api, ApiError } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import { RichTextEditor, RichTextRenderer } from '@/components/ui/RichTextEditor'
import { previewSnippet, type LinkedConversationSummary } from '@/lib/conversations'
import { canWith, type Role } from '@/lib/permissions'

interface Ticket {
  id: string
  name: string
  status: 'open' | 'in_progress' | 'closed'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  is_major: boolean
  due_at: string | null
  description: unknown
  description_plain: string
  contact_id: string
  category_id: string
  assigned_to: string | null
  theme_id: string | null
  flow_id: string | null
  created_by: string
  closed_by: string | null
  closed_at: string | null
  reopened_by: string | null
  reopened_at: string | null
  created_at: string
  updated_at: string
}

interface AttachedMessage {
  message_id: string
  ticket_id: string
  body: string | null
  direction: 'in' | 'out'
  created_at: string
  note: string | null
  /**
   * Whether the pinned message carries a file of its own. The API decides
   * it, row by row: a message without a file has nothing to preview or to
   * download, so the interface offers no control for it.
   */
  has_file?: boolean
  filename?: string | null
}

/**
 * The state of one attachment's bytes inside the browser.
 *
 * The bytes never come from a URL the API signed: the API serves them and
 * re-checks the permission on every request, so the file only exists here
 * while the row is open.
 */
type AttachmentMedia =
  | { status: 'loading' }
  | { status: 'ready'; url: string; contentType: string }
  | { status: 'no-file' }
  | { status: 'error' }

interface TicketMessage {
  id: string
  ticket_id: string
  author_id: string
  body: unknown
  body_plain: string
  role_at_send: Role
  created_at: string
}

interface Agent {
  id: string
  display_name: string | null
  role_key: string
}

interface Project {
  id: string
  name: string
  color: string
  flows: { id: string; name: string }[]
}

/**
 * The six foreign keys of a ticket, resolved to labels in one request
 * (GET /api/tickets/:id/context). The row itself stores uuids; a uuid in a
 * details panel is not information, it is a lookup the reader has to do by hand.
 */
interface TicketContext {
  client: { id: string; name: string } | null
  category: { id: string; name: string } | null
  assignee: { id: string; display_name: string | null; role_key: string | null } | null
  creator: { id: string; display_name: string | null; role_key: string | null } | null
  project: { id: string; name: string } | null
  stage: { id: string; name: string } | null
}

const STATUS_BADGE: Record<Ticket['status'], string> = {
  open: 'bg-emerald-100 text-emerald-700',
  in_progress: 'bg-amber-100 text-amber-700',
  closed: 'bg-slate-200 text-slate-700',
}

const PRIORITY_LABEL: Record<Ticket['priority'], string> = {
  low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente',
}
const CHAT_STATUS: Record<LinkedConversationSummary['status'], string> = {
  open: 'Abierta', pending: 'Pendiente', closed: 'Cerrada',
}
const DATE_LABEL = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
})
const relativeTime = (date: string) => formatDistanceToNow(new Date(date), { addSuffix: true, locale: es })

const ROLE_LABEL: Record<Role, string> = {
  admin: 'Admin',
  supervisor: 'Supervisor',
  soporte: 'Soporte',
}

export default function TicketDetailPage() {
  const toast = useToast()
  const { id } = useParams<{ id: string }>()
  const profile = useAuthStore((s) => s.profile)
  // El permiso es la verdad: `profiles.role` es la columna legacy. El backend
  // exige `ticket.close` y `ticket.reopen` respectivamente.
  const canClose = canWith(profile, 'ticket.close')
  const canReopen = canWith(profile, 'ticket.reopen')
  const canReply = canWith(profile, 'ticket.reply')
  const canUpdate = canWith(profile, 'ticket.update')

  const [ticket, setTicket] = useState<Ticket | null>(null)
  const [context, setContext] = useState<TicketContext | null>(null)
  const [agents, setAgents] = useState<Agent[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [messages, setMessages] = useState<TicketMessage[]>([])
  const [notesState, setNotesState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [conversationLoadFailed, setConversationLoadFailed] = useState(false)
  const [pickersFailed, setPickersFailed] = useState(false)
  const [linkedConvs, setLinkedConvs] = useState<LinkedConversationSummary[]>([])
  const [attachments, setAttachments] = useState<AttachedMessage[]>([])
  /**
   * The bytes of the open attachments, by message id. A row that is not
   * open has no bytes in the browser at all.
   */
  const [media, setMedia] = useState<Record<string, AttachmentMedia>>({})
  /** Why the evidence panel changed on its own (a 403, a failed download). */
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null)
  /** The actor lost every right over this ticket: the case is withdrawn. */
  const [accessLost, setAccessLost] = useState(false)
  // Every object URL this page created. Revoking them is what keeps a
  // permission change from leaving a readable file behind in the browser.
  const objectUrls = useRef<Set<string>>(new Set())
  const mounted = useRef(false)
  // The object URL of each open row, so a row can release just its own.
  const mediaUrls = useRef<Record<string, string>>({})
  // Pending revocations of downloaded files (the browser reads the blob
  // asynchronously, so the URL cannot die in the same tick).
  const pendingTimers = useRef<Set<number>>(new Set())
  const [draft, setDraft] = useState<unknown>({ type: 'doc', content: [] })
  // Recommendation 10: triage controls (priority / due / major) save inline so
  // the operator does not have to leave the case to flag urgency.
  const [triageSaving, setTriageSaving] = useState(false)
  const canMarkMajor = canWith(profile, 'ticket.markMajor')
  // Assignment is three separate powers (issues 3, 5, 9, 10). The PATCH route
  // checks the key that matches each field, so the UI has to gate each control
  // on the same key — a combined "can edit assignment" would offer a select
  // whose save is rejected.
  const canAssign = canWith(profile, 'ticket.assign')
  const canSetProject = canWith(profile, 'theme.create')
  const canMoveFlow = canWith(profile, 'ticket.moveFlow')

  async function patchTriage(patch: Record<string, unknown>) {
    if (!id || busy || triageSaving) return
    setTriageSaving(true)
    setActionError(null)
    try {
      const { data } = await api.patch<{ data: Ticket }>(`/api/tickets/${id}`, patch)
      setTicket(data)
      const confirmation = 'assigned_to' in patch ? 'Responsable actualizado.'
        : 'priority' in patch ? 'Prioridad actualizada.'
        : 'due_at' in patch ? 'Vencimiento actualizado.'
        : 'theme_id' in patch ? 'Proyecto actualizado.'
        : 'flow_id' in patch ? 'Fase actualizada.'
        : 'Cambios guardados.'
      toast(confirmation, 'success')
      await loadContext()
    } catch (err) {
      setActionError((err as ApiError).message)
    } finally {
      setTriageSaving(false)
    }
  }
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)

  async function loadTicket() {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ data: Ticket }>(`/api/tickets/${id}`)
      setTicket(res.data)
      // The ticket is readable: the withdrawal notice does not follow the
      // operator to the next case.
      setAccessLost(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        // The actor lost every right over the ticket: the cached history of
        // the case leaves the screen instead of staying readable.
        setAccessLost(true)
        setTicket(null)
        setMessages([])
        setAttachments([])
        setLinkedConvs([])
        releaseAllMedia()
        return
      }
      setError(err instanceof ApiError && err.status === 404 ? 'No encontramos esta incidencia.' : 'No se pudo cargar la incidencia.')
    } finally {
      setLoading(false)
    }
  }

  async function loadContext() {
    if (!id) return
    try {
      const res = await api.get<{ data: TicketContext }>(`/api/tickets/${id}/context`)
      setContext(res.data)
    } catch {
      setContext(null)
    }
  }

  async function loadAttachments() {
    if (!id) return
    try {
      // W1: the WhatsApp evidence pinned to this ticket. Non-fatal — a ticket
      // without evidence is normal, not broken.
      const res = await api.get<{ data: AttachedMessage[] }>(`/api/tickets/${id}/attachments`)
      // The list is re-read: whatever was open belongs to the previous
      // listing, and its bytes must not survive it.
      releaseAllMedia()
      setAttachments(res.data)
      setAttachmentNotice(null)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        // The evidence of this ticket is no longer readable: the cached rows
        // leave the screen (they are the client's words).
        releaseAllMedia()
        setAttachments([])
        setAttachmentNotice('Ya no puedes ver los adjuntos de esta incidencia.')
        return
      }
      setAttachmentNotice('No se pudieron cargar los mensajes adjuntos.')
    }
  }

  async function loadMessages() {
    if (!id) return
    try {
      const res = await api.get<{ data: TicketMessage[] }>(`/api/tickets/${id}/messages`)
      setMessages(res.data)
      setNotesState('ready')
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setMessages([])
      setNotesState('error')
    }
  }

  async function loadLinkedConversations() {
    if (!id) return
    try {
      const res = await api.get<{ data: LinkedConversationSummary[] }>(`/api/tickets/${id}/conversations`)
      setLinkedConvs(res.data)
      setConversationLoadFailed(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setLinkedConvs([])
        return
      }
      setConversationLoadFailed(true)
    }
  }

  /**
   * Releases the bytes of one row: the object URL dies and the row forgets
   * them. Called when the row is replaced, when the permission is lost, and
   * when the list is re-read.
   */
  function releaseMedia(messageId: string) {
    const url = mediaUrls.current[messageId]
    if (url) {
      URL.revokeObjectURL(url)
      objectUrls.current.delete(url)
      delete mediaUrls.current[messageId]
    }
  }

  /** Releases every byte this page holds. */
  function releaseAllMedia() {
    for (const messageId of Object.keys(mediaUrls.current)) releaseMedia(messageId)
    setMedia({})
  }

  /**
   * A row the actor can no longer open leaves the list: its text is the
   * client's words and its bytes are gone.
   */
  function dropAttachment(messageId: string) {
    releaseMedia(messageId)
    setMedia((prev) => {
      const next = { ...prev }
      delete next[messageId]
      return next
    })
    setAttachments((prev) => prev.filter((a) => a.message_id !== messageId))
  }

  /**
   * Opens an attachment. The bytes come from the API (the browser never
   * holds a signed URL that would outlive the permission), so a 403 here
   * means the actor lost the right to see this specific file.
   */
  async function openAttachment(messageId: string) {
    if (!id) return
    setAttachmentNotice(null)
    setMedia((prev) => ({ ...prev, [messageId]: { status: 'loading' } }))
    try {
      const file = await api.getRaw(`/api/tickets/${id}/attachments/${messageId}`)
      if (!mounted.current) return
      releaseMedia(messageId)
      const url = URL.createObjectURL(file.blob)
      objectUrls.current.add(url)
      mediaUrls.current[messageId] = url
      setMedia((prev) => ({
        ...prev,
        [messageId]: { status: 'ready', url, contentType: file.contentType },
      }))
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        dropAttachment(messageId)
        setAttachmentNotice('Ese adjunto ya no está disponible para ti.')
        return
      }
      if (err instanceof ApiError && err.status === 404) {
        if (err.code === 'attachment_file_not_found') {
          // The message is pinned, but it carries no file (a text-only
          // message). The row stays: the evidence is still there.
          setMedia((prev) => ({ ...prev, [messageId]: { status: 'no-file' } }))
          return
        }
        // The message is no longer attached to this ticket: the row leaves.
        dropAttachment(messageId)
        setAttachmentNotice('Ese adjunto ya no está disponible para ti.')
        return
      }
      setMedia((prev) => ({ ...prev, [messageId]: { status: 'error' } }))
      setAttachmentNotice('No se pudo abrir el archivo.')
    }
  }

  /**
   * Downloads an attachment. Same bytes, same authorization check; the API
   * answers with `Content-Disposition: attachment` when `download=1`.
   */
  async function downloadAttachment(messageId: string) {
    if (!id) return
    setAttachmentNotice(null)
    try {
      const file = await api.getRaw(
        `/api/tickets/${id}/attachments/${messageId}?download=1`,
      )
      if (!mounted.current) return
      const filename = filenameFrom(file.contentDisposition, `adjunto-${messageId}`)
      const url = URL.createObjectURL(file.blob)
      objectUrls.current.add(url)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      // The browser reads the blob asynchronously: the URL dies a beat later,
      // not in the same tick.
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(url)
        objectUrls.current.delete(url)
        pendingTimers.current.delete(timer)
      }, 1000)
      pendingTimers.current.add(timer)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        dropAttachment(messageId)
        setAttachmentNotice('Ese adjunto ya no está disponible para ti.')
        return
      }
      setAttachmentNotice('No se pudo descargar el archivo.')
    }
  }

  // Nothing survives the page: every object URL is revoked when the operator
  // leaves the ticket, so no file stays readable in the browser.
  useEffect(() => {
    mounted.current = true
    const urls = objectUrls.current
    const timers = pendingTimers.current
    return () => {
      mounted.current = false
      for (const timer of timers) window.clearTimeout(timer)
      timers.clear()
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])

  useEffect(() => {
    if (id) void loadTicket()
  }, [id])

  // Load display names in parallel with the ticket.
  useEffect(() => {
    if (!id) return
    void loadContext()
  }, [id])

  useEffect(() => {
    let active = true
    const tasks = [
      ...(canAssign ? [api.get<{ data: Agent[] }>('/api/users/assignable').then(({ data }) => {
        if (active) setAgents(data)
      })] : []),
      ...(canSetProject || canMoveFlow ? [api.get<{ data: Project[] }>('/api/themes').then(({ data }) => {
        if (active) setProjects(data)
      })] : []),
    ]
    void Promise.allSettled(tasks).then((results) => {
      if (active) setPickersFailed(results.some((result) => result.status === 'rejected'))
    })
    return () => { active = false }
  }, [canAssign, canSetProject, canMoveFlow])

  useEffect(() => {
    if (id && ticket?.id === id) {
      void loadMessages()
      void loadLinkedConversations()
      void loadAttachments()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, ticket?.id])

  async function changeStatus(action: 'close' | 'reopen') {
    if (!ticket || busy || triageSaving) return
    setBusy(true)
    setStatusError(null)
    try {
      const { data } = await api.post<{ data: Ticket }>(`/api/tickets/${ticket.id}/${action}`)
      setTicket(data)
      toast(action === 'close' ? 'Incidencia cerrada.' : 'Incidencia reabierta.', 'success')
      await loadContext()
    } catch (err) {
      setStatusError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  async function sendMessage() {
    if (!ticket || !id || busy || triageSaving || !hasText(draft)) return
    setBusy(true)
    setSendError(null)
    try {
      await api.post(`/api/tickets/${id}/messages`, { body: draft })
      setDraft({ type: 'doc', content: [] })
      await loadMessages()
    } catch (err) {
      setSendError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const backLink = (
    <Link to="/incidencias" className="btn-ghost min-h-11 w-fit self-start text-sm">
      <ArrowLeft size={16} aria-hidden="true" />
      Incidencias
    </Link>
  )
  if (loading || accessLost || error || !ticket || ticket.id !== id) {
    return (
      <div className="mx-auto max-w-5xl space-y-3">
        {backLink}
        <div className="card space-y-3 p-5 text-sm" role="status">
          <p className={accessLost || error ? 'text-slate-800' : 'text-slate-500'}>
            {accessLost ? 'Ya no tienes acceso a esta incidencia.' : error ?? 'Cargando incidencia…'}
          </p>
          {error && !accessLost && (
            <button type="button" className="btn-ghost min-h-11" onClick={() => void loadTicket()}>Reintentar</button>
          )}
        </div>
      </div>
    )
  }

  const isClosed = ticket.status === 'closed'
  const isOverdue = !isClosed && ticket.due_at !== null && Date.parse(ticket.due_at) < Date.now()
  const currentProject = projects.find((p) => p.id === ticket.theme_id)
  const phaseOptions = currentProject?.flows ?? []
  const showAttachments = attachments.length > 0 || attachmentNotice
  const showConversations = linkedConvs.length > 0 || conversationLoadFailed
  const actionDisabled = busy || triageSaving
  const canChangeProject = canSetProject && (canMoveFlow || !ticket.flow_id)

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 pb-3">
      {backLink}
      <header className="card flex flex-wrap items-start justify-between gap-4 p-4 sm:p-6">
        <div className="min-w-0 flex-1 basis-64">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium">
            <span className={clsx('rounded-full px-2.5 py-1', STATUS_BADGE[ticket.status])}>
              {ticket.status === 'open' ? 'Abierta' : ticket.status === 'in_progress' ? 'En curso' : 'Cerrada'}
            </span>
            {isOverdue && <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-red-700"><Calendar size={13} aria-hidden="true" /> Vencida</span>}
            {ticket.is_major && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-800">Incidencia mayor</span>}
          </div>
          <h1 className="break-words text-2xl font-semibold leading-tight tracking-tight text-slate-900 sm:text-3xl">{ticket.name}</h1>
        </div>
        {(!isClosed ? canClose : canReopen) && (
          <button
            type="button"
            onClick={() => void changeStatus(isClosed ? 'reopen' : 'close')}
            disabled={actionDisabled}
            className="btn-ghost min-h-11 shrink-0 border border-slate-200 text-sm"
          >
            {isClosed ? <RotateCcw size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
            {isClosed ? 'Reabrir incidencia' : 'Cerrar incidencia'}
          </button>
        )}
        {statusError && <p role="alert" className="w-full rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{statusError}</p>}
      </header>

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(17rem,20rem)] lg:grid-rows-[auto_auto_1fr]">
        <section className="card min-w-0 p-4 sm:p-5 lg:col-start-1 lg:row-start-1" aria-labelledby="incident-description">
          <h2 id="incident-description" className="mb-2 font-semibold text-slate-900">Descripción</h2>
          {ticket.description_plain?.trim() ? (
            <div className="prose prose-sm max-w-none break-words text-slate-800">
              <RichTextRenderer value={ticket.description} />
            </div>
          ) : <p className="text-sm text-slate-500">Sin descripción.</p>}
        </section>

        <aside className="card min-w-0 space-y-4 p-4 sm:p-5 lg:col-start-2 lg:row-start-1 lg:row-span-3" aria-labelledby="incident-info">
          <h2 id="incident-info" className="font-semibold text-slate-900">Datos del caso</h2>
          <dl className="grid gap-x-4 gap-y-4 sm:grid-cols-2 lg:grid-cols-1">
            <Detail label="Cliente">
              {context?.client ? (
                <Link to={`/contacts/${context.client.id}`} className="inline-flex max-w-full items-center gap-1 break-words font-medium text-brand-700 hover:underline">
                  {context.client.name} <ArrowUpRight size={14} className="shrink-0" aria-hidden="true" />
                </Link>
              ) : '—'}
            </Detail>
            <Detail label="Categoría">{context?.category?.name ?? '—'}</Detail>
            <Detail label="Responsable">
              {canAssign ? (
                <select className="input min-h-11 w-full text-sm" aria-label="Responsable" value={ticket.assigned_to ?? ''}
                  disabled={actionDisabled}
                  onChange={(e) => void patchTriage({ assigned_to: e.target.value || null })}
                >
                  <option value="">Sin asignar</option>
                  {ticket.assigned_to && !agents.some((a) => a.id === ticket.assigned_to) && (
                    <option value={ticket.assigned_to}>{context?.assignee ? personName(context.assignee) : 'Responsable actual'}</option>
                  )}
                  {agents.map((a) => <option key={a.id} value={a.id}>{personName(a)}</option>)}
                </select>
              ) : ticket.assigned_to ? personName(context?.assignee) : 'Sin asignar'}
            </Detail>
            <Detail label="Prioridad">
              {canUpdate ? (
                <select className="input min-h-11 w-full text-sm" aria-label="Prioridad"
                  value={ticket.priority} disabled={actionDisabled}
                  onChange={(e) => void patchTriage({ priority: e.target.value })}
                >
                  {Object.entries(PRIORITY_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              ) : PRIORITY_LABEL[ticket.priority]}
            </Detail>
            <Detail label="Vencimiento">
              {canUpdate ? (
                <input className="input min-h-11 w-full min-w-0 text-sm" type="date" aria-label="Vencimiento"
                  value={ticket.due_at?.slice(0, 10) ?? ''} disabled={actionDisabled}
                  onChange={(e) => void patchTriage({ due_at: e.target.value ? `${e.target.value}T17:00:00.000Z` : null })}
                />
              ) : ticket.due_at ? DATE_LABEL.format(new Date(ticket.due_at)) : 'Sin fecha'}
            </Detail>
            <Detail label="Proyecto">
              {canChangeProject ? (
                <select className="input min-h-11 w-full text-sm" aria-label="Proyecto" value={ticket.theme_id ?? ''}
                  disabled={actionDisabled}
                  onChange={(e) => void patchTriage({
                    theme_id: e.target.value || null,
                    ...(ticket.flow_id ? { flow_id: null } : {}),
                  })}
                >
                  <option value="">Sin proyecto</option>
                  {ticket.theme_id && !currentProject && (
                    <option value={ticket.theme_id}>{context?.project?.name ?? 'Proyecto actual'}</option>
                  )}
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              ) : ticket.theme_id ? context?.project?.name ?? '—' : 'Sin proyecto'}
            </Detail>
            {ticket.theme_id && (
              <Detail label="Fase">
                {canMoveFlow && currentProject ? (
                  <select className="input min-h-11 w-full text-sm" aria-label="Fase" value={ticket.flow_id ?? ''}
                    disabled={actionDisabled}
                    onChange={(e) => void patchTriage({ flow_id: e.target.value || null })}
                  >
                    <option value="">Sin fase</option>
                    {ticket.flow_id && !phaseOptions.some((f) => f.id === ticket.flow_id) && (
                      <option value={ticket.flow_id}>{context?.stage?.name ?? 'Fase actual'}</option>
                    )}
                    {phaseOptions.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
                  </select>
                ) : context?.stage?.name ?? 'Sin fase'}
              </Detail>
            )}
          </dl>
          {actionError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}
          {pickersFailed && <p role="status" className="text-sm text-amber-800">No se pudieron cargar todas las opciones.</p>}
          {canMarkMajor && (
            <div>
              <label title="Destaca esta incidencia para priorizar su seguimiento"
                className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={ticket.is_major} disabled={actionDisabled}
                  aria-describedby="major-incident-help"
                  onChange={(e) => void patchTriage({ is_major: e.target.checked })} />
                Incidencia mayor
              </label>
              <p id="major-incident-help" className="text-xs text-slate-500">Destaca esta incidencia para priorizar su seguimiento.</p>
            </div>
          )}
          <p className="border-t border-slate-100 pt-3 text-xs leading-relaxed text-slate-500">
            Creada <time dateTime={ticket.created_at}>{relativeTime(ticket.created_at)}</time>
            {context?.creator && <> por {personName(context.creator)}</>}
            {isClosed && ticket.closed_at && <> · Cerrada <time dateTime={ticket.closed_at}>{relativeTime(ticket.closed_at)}</time></>}
          </p>
        </aside>

        <section className="card min-w-0 space-y-4 p-4 sm:p-5 lg:col-start-1 lg:row-start-2" aria-labelledby="incident-notes">
          <div>
            <h2 id="incident-notes" className="font-semibold text-slate-900">Notas internas</h2>
            <p className="mt-1 text-sm text-slate-500">Solo para el equipo. No se envían al cliente.</p>
          </div>
          {notesState === 'loading' && <p className="text-sm text-slate-500" role="status">Cargando notas…</p>}
          {notesState === 'error' && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-700" role="status">
              No se pudo actualizar la lista de notas.
              <button type="button" className="btn-ghost min-h-11" onClick={() => void loadMessages()}>Reintentar</button>
            </div>
          )}
          {notesState === 'ready' && messages.length === 0 && <p className="text-sm text-slate-500">Aún no hay notas.</p>}
          {messages.length > 0 && (
            <ol className="space-y-3">
              {messages.map((m) => (
                <li key={m.id} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">{ROLE_LABEL[m.role_at_send]}</span>
                    <time dateTime={m.created_at}>{relativeTime(m.created_at)}</time>
                  </div>
                  <div className="prose prose-sm max-w-none break-words rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-slate-800">
                    <RichTextRenderer value={m.body} />
                  </div>
                </li>
              ))}
            </ol>
          )}
          {canReply && !isClosed && (
            <div className="space-y-2 border-t border-slate-100 pt-4">
              <RichTextEditor value={draft} onChange={setDraft} placeholder="Escribe una nota interna…" compact />
              {sendError && <p role="alert" className="text-sm text-red-700">{sendError}</p>}
              <div className="flex justify-end">
                <button type="button" onClick={() => void sendMessage()} disabled={actionDisabled || !hasText(draft)}
                  className="btn-primary min-h-11 text-sm">
                  <Send size={16} aria-hidden="true" /> Añadir nota
                </button>
              </div>
            </div>
          )}
        </section>

        {(showAttachments || showConversations) && (
          <section className="card min-w-0 space-y-4 p-4 sm:p-5 lg:col-start-1 lg:row-start-3" aria-labelledby="incident-evidence">
            <h2 id="incident-evidence" className="font-semibold text-slate-900">Evidencia de WhatsApp</h2>
            {showConversations && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium text-slate-700">Conversaciones vinculadas</h3>
                {conversationLoadFailed && <p className="text-sm text-amber-800">No se pudieron cargar las conversaciones vinculadas.</p>}
                <ul className="space-y-2">
                  {linkedConvs.map((c) => (
                    <li key={c.id}>
                      <Link to={`/inbox/${c.id}`} className="flex min-h-11 min-w-0 items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm hover:border-brand-300">
                        <Inbox size={16} className="shrink-0 text-slate-500" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate font-medium text-slate-900">
                          {c.last_message_preview?.trim() ? previewSnippet(c.last_message_preview, 64) : 'Abrir conversación'}
                        </span>
                        <span className="shrink-0 text-xs text-slate-600">{CHAT_STATUS[c.status]}</span>
                        <ArrowUpRight size={15} className="shrink-0 text-slate-500" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {showAttachments && (
              <div className="space-y-2">
                <h3 className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <Paperclip size={14} aria-hidden="true" /> Mensajes adjuntos
                </h3>
                {attachmentNotice && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{attachmentNotice}</p>}
                {attachments.length > 0 && (
                  <ul className="space-y-2">
                    {attachments.map((a, index) => {
                      const rowMedia = media[a.message_id]
                      return (
                        <li
                          key={a.message_id}
                          className={clsx(
                            'rounded-xl border px-3 py-2 text-sm',
                            a.direction === 'in'
                              ? 'border-slate-200 bg-slate-50'
                              : 'border-brand-200 bg-brand-50',
                          )}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                            <span className="font-medium">
                              {a.direction === 'in' ? 'Cliente' : 'Nosotros'}
                            </span>
                            <span>{relativeTime(a.created_at)}</span>
                          </div>
                          <p className="mt-1 whitespace-pre-wrap break-words text-slate-800">
                            {a.body || '(sin contenido)'}
                          </p>
                          {a.filename && (
                            <p className="mt-1 truncate text-xs text-slate-500">{a.filename}</p>
                          )}
                          {/* The same rule as the listing: the file is opened through
                              the API, which re-checks the permission on every
                              request. A 403 withdraws the row. A pinned message
                              without a file gets no control at all. */}
                          {a.has_file !== false && (
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void openAttachment(a.message_id)}
                                disabled={rowMedia?.status === 'loading'}
                                className="btn-ghost min-h-11 text-xs"
                                aria-label={`Ver el archivo adjunto ${index + 1}`}
                              >
                                <Eye size={12} />
                                Ver
                              </button>
                              <button
                                type="button"
                                onClick={() => void downloadAttachment(a.message_id)}
                                className="btn-ghost min-h-11 text-xs"
                                aria-label={`Descargar el archivo adjunto ${index + 1}`}
                              >
                                <Download size={12} />
                                Descargar
                              </button>
                            </div>
                          )}
                          {rowMedia?.status === 'loading' && (
                            <p className="mt-1 text-xs text-slate-500">Abriendo el archivo…</p>
                          )}
                          {rowMedia?.status === 'ready' && (
                            <AttachmentPreview url={rowMedia.url} contentType={rowMedia.contentType} />
                          )}
                          {rowMedia?.status === 'no-file' && (
                            <p className="mt-1 text-xs text-slate-500">
                              Ese mensaje no tiene un archivo adjunto.
                            </p>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-1 min-h-5 min-w-0 break-words text-sm text-slate-900">{children}</dd>
    </div>
  )
}

/** A person's display name, falling back to something readable, never a uuid. */
function personName(
  p: { display_name: string | null; role_key: string | null } | null | undefined,
): string {
  if (!p) return '—'
  return p.display_name?.trim() || p.role_key || 'Sin nombre'
}

/** TipTap can contain an empty paragraph after clearing the editor. */
function hasText(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as { text?: unknown; content?: unknown }
  return (typeof node.text === 'string' && Boolean(node.text.trim()))
    || (Array.isArray(node.content) && node.content.some(hasText))
}

/**
 * The preview of an open attachment.
 *
 * The bytes come from an object URL the page owns; there is no <img src> to
 * a signed Storage URL, so nothing here survives the permission.
 */
function AttachmentPreview({ url, contentType }: { url: string; contentType: string }) {
  if (contentType.startsWith('image/')) {
    return (
      <img
        src={url}
        alt="Vista previa del archivo adjunto"
        className="mt-2 max-h-64 rounded border border-slate-200"
      />
    )
  }
  if (contentType.startsWith('audio/')) {
    return (
      <audio
        src={url}
        controls
        aria-label="Vista previa del archivo adjunto"
        className="mt-2 w-full max-w-sm"
      />
    )
  }
  if (contentType.startsWith('video/')) {
    return (
      <video
        src={url}
        controls
        aria-label="Vista previa del archivo adjunto"
        className="mt-2 max-h-64 rounded border border-slate-200"
      />
    )
  }
  return (
    <p className="mt-1 text-xs text-slate-500">
      Este tipo de archivo no se puede previsualizar: usa «Descargar».
    </p>
  )
}

/**
 * The file name the API sent in `Content-Disposition`, or a readable
 * fallback. The API is the one that knows the name.
 */
function filenameFrom(header: string | null, fallback: string): string {
  if (!header) return fallback
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)
  const encoded = utf8?.[1]
  if (encoded) {
    try {
      return decodeURIComponent(encoded)
    } catch {
      return encoded
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header)
  const name = plain?.[1]
  return name ? name.trim() : fallback
}
