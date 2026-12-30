import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton'
import { useToast } from '@/components/ui/Toast'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  ChevronLeft,
  Clock,
  ChevronRight,
  ArrowUp,
  Plus,
  Hand,
  ArrowRightLeft,
  ChevronDown,
  CircleCheck,
  Download,
  LifeBuoy,
  MessageCircle,
  MoreHorizontal,
  Forward,
  Paperclip,
  Search,
  UserRound,
} from 'lucide-react'
import { format, formatDistanceToNow, isToday } from 'date-fns'
import { es } from 'date-fns/locale'
import clsx from 'clsx'
import { apiFetch, apiFetchRaw, api, ApiError } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import { canWith } from '@/lib/permissions'
import { clearDraft, draftKey, readDraft, writeDraft } from '@/lib/drafts'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { splitChatLinks } from '@/lib/chatLinks'
import { NewConversationDialog, StartTemplateDialog, ForwardDialog } from '@/components/conversation/OutboundDialogs'
import { ConversationDetailPanel } from '@/components/conversation/ConversationDetailPanel'
import { MESSAGE_SEARCH_MAX_LENGTH, MessageSearchResults } from '@/components/conversation/MessageSearchResults'
import {
  liveCursor,
  CONVERSATION_READ_EVENT,
  mergeConversationMessages,
  previewSnippet,
  type Conversation,
  type ConversationDetail,
  type ConversationMessage,
} from '@/lib/conversations'

interface AssignableAgent {
  id: string
  display_name: string | null
  role: 'admin' | 'supervisor' | 'soporte'
  role_key: string
}

/**
 * Mezcla el detalle que llega con el que ya está en pantalla.
 *
 * La fila de la conversación se toma tal cual: el estado, los no leídos y el
 * titular cambian sin que haya un mensaje nuevo. El hilo se une por id, para
 * que el refresco no repita lo que ya se ve y para que un mensaje que vuelve
 * con su estado de entrega actualizado lo traiga.
 */
function merge(incoming: ConversationDetail, prev: ConversationDetail): ConversationDetail {
  const messages = mergeConversationMessages(prev.messages, incoming.messages)
  const conversation = JSON.stringify(incoming.conversation) === JSON.stringify(prev.conversation)
    ? prev.conversation : incoming.conversation
  return messages === prev.messages && conversation === prev.conversation ? prev : { conversation, messages }
}

/**
 * Conversation detail with thread + reply composer + the detail panel.
 *
 * The panel (contact, responsible, incidents, internal notes) lives to the
 * right of the chat on desktop and opens as an overlay on narrow screens.
 * The chat is NOT unmounted when the panel opens: that is what keeps the
 * draft and the reading position.
 *
 * Ownership controls: "Tomar" (unassigned queue), "Pedir apoyo" (W3) and
 * "Reasignar" (W4, admin/supervisor only).
 */
export default function ConversationDetailPage() {
  const toast = useToast()
  const { id = '' } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const unreadOnly = searchParams.get('unread') === '1'
  const targetMessage = searchParams.get('message') || null
  const requestedArchive = searchParams.get('estado') === 'cerradas'
  const originId = searchParams.get('origen') || ''
  const detailKey = `${id}:${targetMessage ?? ''}`
  const currentDetailKey = useRef(detailKey)
  useLayoutEffect(() => {
    currentDetailKey.current = detailKey
    return () => { currentDetailKey.current = '' }
  }, [detailKey])
  const currentId = useRef(id)
  useEffect(() => {
    currentId.current = id
    return () => { currentId.current = '' }
  }, [id])
  const profile = useAuthStore((s) => s.profile)
  const canReply = canWith(profile, 'conversation.assign')
  const canReassign = canWith(profile, 'conversation.reassign')
  const canEscalate = canWith(profile, 'conversation.escalate')
  const role = profile?.role_key ?? profile?.role
  const directHelp = role === 'soporte'

  /**
   * The permissions of the panel are the permissions of EACH SECTION, not of
   * the screen: reading the incidents needs `ticket.read` and opening one
   * needs `ticket.create`; reading the notes needs `conversation.read` and
   * writing one needs `conversation.assign`. The server checks them again.
   */
  const canReadIncidents = canWith(profile, 'ticket.read')
  const canCreateIncidents = canWith(profile, 'ticket.create')
  const canUnlinkIncidents = canWith(profile, 'ticket.assign')
  const canReadNotes = canWith(profile, 'conversation.read')
  const canCreateNotes = canWith(profile, 'conversation.assign')

  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const archiveView = !unreadOnly && (requestedArchive || detail?.conversation.status === 'closed')
  const [inboxItems, setInboxItems] = useState<Conversation[]>([])
  const inboxRequest = useRef(0)
  const [failedArchive, setFailedArchive] = useState<boolean | null>(null)
  const [inboxSearch, setInboxSearch] = useState('')
  const [loadedArchive, setLoadedArchive] = useState<boolean | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [draggingChat, setDraggingChat] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const readInFlight = useRef(new Set<string>())
  const [error, setError] = useState<string | null>(null)
  const [selection, setSelection] = useState<{ chat: string; agent: string; file: File } | null>(null)
  const file = selection?.chat === id && selection.agent === profile?.id ? selection.file : null
  const [draft, setDraft] = useState('')
  /** The panel is an overlay on narrow screens and a column on desktop. */
  const [panelOpen, setPanelOpen] = useState(false)
  const [newConversationOpen, setNewConversationOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [forwardMessage, setForwardMessage] = useState<ConversationMessage | null>(null)
  const chooseForward = useCallback((message: ConversationMessage) => setForwardMessage(message), [])
  /**
   * The draft belongs to ONE (agent, chat) pair. The agent id comes from the
   * resolved profile (the API decides who the agent is, never the browser),
   * and the chat id from the route. The key carries both, so the browser
   * never mixes two people's answers.
   */
  const agentId = profile?.id ?? null
  const draftScope = agentId && id ? draftKey(agentId, id) : null
  const [draftScopeLoaded, setDraftScopeLoaded] = useState<string | null>(null)
  /** The actor lost every right over this chat: the case is withdrawn. */
  const [accessLost, setAccessLost] = useState(false)
  const sendInFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const [agents, setAgents] = useState<AssignableAgent[]>([])
  const [agentsLoading, setAgentsLoading] = useState(false)
  const [agentsError, setAgentsError] = useState(false)
  const [actionsOpen, setActionsOpen] = useState(false)
  const [expandedAction, setExpandedAction] = useState<'help' | 'transfer' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const actionsButtonRef = useRef<HTMLButtonElement>(null)
  const [ownerChoice, setOwnerChoice] = useState('')
  const [reason, setReason] = useState('')

  // W1: pick messages here, pin them to a ticket there.
  const [attachMode, setAttachMode] = useState(false)
  const [selectedMessages, setSelectedMessages] = useState<Set<string>>(new Set())
  const [attachTicket, setAttachTicket] = useState('')
  const [attachError, setAttachError] = useState<string | null>(null)

  /**
   * The conversation the screen is showing. When the route changes, the
   * previous conversation leaves the screen BEFORE the new one arrives: the
   * panel must never show the contact of one client next to the incidents of
   * another.
   */
  const [detailScope, setDetailScope] = useState<string | null>(null)
  if (detailScope !== detailKey) {
    setDetailScope(detailKey)
    setDetail(null)
    setError(null)
    setAccessLost(false)
    setPanelOpen(false)
    setActionsOpen(false)
    setExpandedAction(null)
    setActionError(null)
    setOwnerChoice('')
    setReason('')
    setSendError(null)
    setAttachMode(false)
    setSelectedMessages(new Set())
    setAttachTicket('')
    setAttachError(null)
  }

  useEffect(() => {
    if (!actionsOpen) return
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !actionsRef.current?.contains(event.target)) {
        setActionsOpen(false)
      }
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setActionsOpen(false)
      if (actionsRef.current?.contains(document.activeElement)) actionsButtonRef.current?.focus()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [actionsOpen])

  const toggleMessage = useCallback((messageId: string) => {
    setSelectedMessages((prev) => {
      const next = new Set(prev)
      if (next.has(messageId)) next.delete(messageId)
      else next.add(messageId)
      return next
    })
  }, [])

  /**
   * Changing chat (or agent) leaves the previous draft behind: the draft of
   * one client never appears in another client's conversation.
   *
   * This is React's "adjust the state when the inputs change" pattern: the
   * draft is re-read during the render that follows the change, not in an
   * effect, so the screen never shows one frame with the wrong draft.
   */
  if (draftScope !== draftScopeLoaded) {
    setDraftScopeLoaded(draftScope)
    setDraft(draftScope && agentId ? readDraft(agentId, id) : '')
  }

  /** Writes the draft as the operator types, under the (agent, chat) key. */
  function updateDraft(value: string) {
    setDraft(value)
    if (agentId) writeDraft(agentId, id, value)
  }

  /**
   * The actor lost every right over this chat (the API answered 403): the
   * cached history leaves the screen and the draft of a chat that can no
   * longer be opened goes with it.
   */
  function withdrawAccess() {
    setAccessLost(true)
    setDetail(null)
    setDraft('')
    setInboxSearch('')
    if (agentId) clearDraft(agentId, id)
  }

  async function attachSelected() {
    if (!attachTicket || selectedMessages.size === 0) return
    setBusy(true)
    setAttachError(null)
    try {
      await api.post(`/api/tickets/${attachTicket}/attachments`, {
        message_ids: [...selectedMessages],
      })
      toast('Mensajes adjuntados a la incidencia.', 'success')
      setSelectedMessages(new Set())
      setAttachMode(false)
    } catch (err) {
      setAttachError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const query = targetMessage ? `?message=${encodeURIComponent(targetMessage)}` : ''
      const d = await api.get<{ data: ConversationDetail }>(`/api/conversations/${id}${query}`)
      if (currentDetailKey.current !== detailKey) return
      setDetail((prev) => (prev ? merge(d.data, prev) : d.data))
      // The chat is readable: the withdrawal notice of a previous chat (or a
      // previous attempt) does not follow the operator to this one.
      setAccessLost(false)
    } catch (err) {
      if (currentDetailKey.current !== detailKey) return
      if (err instanceof ApiError && err.status === 403) {
        // The chat is not readable any more: the history leaves the screen.
        withdrawAccess()
        return
      }
      setError((err as ApiError).message)
    } finally {
      if (currentDetailKey.current === detailKey) setLoading(false)
    }
  }

  /**
   * El refresco en vivo: pregunta solo lo nuevo y lo mezcla con lo que ya
   * está en pantalla.
   *
   * Pasa por la API y no por una suscripción porque el navegador no tiene
   * credencial de datos: cada pasada vuelve a comprobar la sesión y los
   * permisos, que es justo lo que hace segura una pantalla compartida.
   */
  async function refresh() {
    if (!id || loading || !detail) return
    try {
      // Keep verifying access while showing an old excerpt, without merging
      // the live tail into that excerpt or jumping away from the chosen hit.
      const cursor = targetMessage ? detail?.conversation.last_message_at : detail ? liveCursor(detail.messages) : null
      const query = cursor ? `?since=${encodeURIComponent(cursor)}` : ''
      const d = await api.get<{ data: ConversationDetail }>(`/api/conversations/${id}${query}`)
      if (currentDetailKey.current !== detailKey) return
      setDetail((prev) => targetMessage
        ? prev && { ...prev, conversation: d.data.conversation }
        : prev ? merge(d.data, prev) : d.data)
    } catch (err) {
      if (currentDetailKey.current !== detailKey) return
      if (err instanceof ApiError && err.status === 403) {
        // El chat dejó de ser legible: el historial sale de la pantalla, igual
        // que en la carga inicial.
        withdrawAccess()
        return
      }
      throw err
    }
  }

  useLiveRefresh(refresh, { intervalMs: 3000, enabled: Boolean(id) && !accessLost && !loading })

  useEffect(() => {
    if (id) void load()
  }, [detailKey])

  const loadInbox = useCallback(async () => {
    const sequence = ++inboxRequest.current
    try {
      const response = await api.get<{ data: Conversation[] }>(archiveView ? '/api/conversations?status=closed' : '/api/conversations')
      if (sequence !== inboxRequest.current) return
      setInboxItems((prev) => JSON.stringify(prev) === JSON.stringify(response.data) ? prev : response.data)
      setLoadedArchive(archiveView)
      setFailedArchive(null)
    } catch (error) {
      if (sequence === inboxRequest.current) setFailedArchive(archiveView)
      throw error
    }
  }, [archiveView])

  useEffect(() => {
    void loadInbox().catch(() => {})
  }, [loadInbox])
  useLiveRefresh(loadInbox, { intervalMs: 10000, enabled: loadedArchive === archiveView || failedArchive === archiveView })

  useEffect(() => {
    const snapshot = detail?.conversation
    if (targetMessage || loading || accessLost || !detail || !snapshot || snapshot.id !== id || snapshot.status === 'closed' ||
        !snapshot.last_message_at || snapshot.unread_count <= 0 ||
        !detail.messages.some((message) => message.created_at === snapshot.last_message_at)) return

    const key = [id, snapshot.last_message_at, snapshot.unread_count, snapshot.assignment_version].join(':')
    const markRead = async () => {
      if (document.hidden || readInFlight.current.has(key)) return
      readInFlight.current.add(key)
      try {
        const response = await api.post<{ data: { updated: boolean } }>(`/api/conversations/${id}/read`, {
          last_message_at: snapshot.last_message_at,
          unread_count: snapshot.unread_count,
          assignment_version: snapshot.assignment_version,
        })
        if (!response.data.updated) return
        const isSameSnapshot = (item: Conversation) => item.id === snapshot.id &&
          item.last_message_at === snapshot.last_message_at && item.unread_count === snapshot.unread_count &&
          item.assignment_version === snapshot.assignment_version
        setDetail((previous) => previous && isSameSnapshot(previous.conversation)
          ? { ...previous, conversation: { ...previous.conversation, unread_count: 0 } }
          : previous)
        setInboxItems((previous) => previous.map((item) => isSameSnapshot(item) ? { ...item, unread_count: 0 } : item))
        window.dispatchEvent(new Event(CONVERSATION_READ_EVENT))
        if (currentId.current) void loadInbox().catch(() => {})
      } catch {
        // Reading still works. The next visible refresh can retry the acknowledgement.
      } finally {
        readInFlight.current.delete(key)
      }
    }

    void markRead()
    document.addEventListener('visibilitychange', markRead)
    return () => document.removeEventListener('visibilitychange', markRead)
  }, [detail, id, targetMessage, accessLost, loading])

  // The picker is not part of opening a chat. Fetch when the picker is expanded, and
  // ignore any response once the menu or conversation has changed.
  useEffect(() => {
    if (!id || !actionsOpen || !expandedAction || (!canReassign && !(canEscalate && !directHelp))) return
    let current = true
    setAgentsLoading(true)
    setAgentsError(false)
    setAgents([])
    void (async () => {
      try {
        const res = await api.get<{ data: AssignableAgent[] }>('/api/users/assignable')
        if (current) setAgents(res.data)
      } catch {
        if (current) setAgentsError(true)
      } finally {
        if (current) setAgentsLoading(false)
      }
    })()
    return () => { current = false }
  }, [id, actionsOpen, expandedAction, canReassign, canEscalate, directHelp])

  async function take() {
    setBusy(true)
    setError(null)
    try {
      await api.post(`/api/conversations/${id}/take`)
      toast('Conversación asignada a ti.', 'success')
      await load()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  async function reassign(agentId: string | null) {
    if (!reason.trim()) {
      setActionError('Indica el motivo de la transferencia')
      return
    }
    if (!detail) return

    setBusy(true)
    setActionError(null)
    try {
      await api.patch(`/api/conversations/${id}`, {
        assigned_agent_id: agentId,
        reason: reason.trim(),
        expected_version: detail.conversation.assignment_version,
      })
      toast(agentId ? 'Conversación transferida.' : 'Conversación devuelta a la cola.', 'success')
      setOwnerChoice('')
      setReason('')
      setActionsOpen(false)
      actionsButtonRef.current?.focus()
      await load()
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === 'version_conflict'
      ) {
        await load()
        setActionError('El chat cambió mientras lo transferías: revisa el titular actual.')
      } else {
        setActionError((err as ApiError).message)
      }
    } finally {
      setBusy(false)
    }
  }

  async function askForHelp(recipientId?: string) {
    if (busy) return
    setBusy(true)
    setActionError(null)
    try {
      const { data } = await api.post<{ data: { supervisor_name?: string | null } }>(
        `/api/conversations/${id}/escalate`, recipientId ? { to_user_id: recipientId } : {},
      )
      if (currentId.current !== id) return
      const recipient = data?.supervisor_name ?? agents.find((agent) => agent.id === recipientId)?.display_name
      toast(recipient ? `Solicitud de apoyo enviada a ${recipient}.` : 'Solicitud de apoyo enviada.', 'success')
      setActionsOpen(false)
      actionsButtonRef.current?.focus()
      await load()
    } catch (err) {
      setActionError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const sendingPdf = Boolean(file && (file.type === 'application/pdf' ||
    ((!file.type || file.type === 'application/octet-stream') && /\.pdf$/i.test(file.name))))

  async function send() {
    if (sendInFlight.current || (!draft.trim() && !file)) return
    sendInFlight.current = true
    setBusy(true)
    setSendError(null)
    try {
      const form = new FormData()
      if (file) { form.append('file', file); form.append('body', sendingPdf ? '' : draft.trim()) }
      const res = file ? await apiFetch<{ data: ConversationMessage }>(`/api/conversations/${id}/messages`, { method: 'POST', body: form }) : await api.post<{ data: ConversationMessage }>(
        `/api/conversations/${id}/messages`,
        { body: draft.trim() },
      )
      if (!sendingPdf && agentId) clearDraft(agentId, id)
      if (currentId.current !== id) return
      setSelection(null)
      if (!sendingPdf) setDraft('')
      setDetail((prev) =>
        prev?.conversation.id === id
          ? {
              ...prev,
              messages: mergeConversationMessages(prev.messages, [res.data]),
            }
          : prev,
      )
    } catch (err) {
      if (currentId.current !== id) return
      if (err instanceof ApiError && err.status === 403) {
        // The chat was taken away while the answer was being written: the
        // history and the draft leave the screen.
        withdrawAccess()
        return
      }
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === 'assignment_changed'
      ) {
        setSendError(
          'Este chat cambió de titular mientras redactabas: tu mensaje no se guardó.',
        )
        await load()
      } else if (err instanceof ApiError && err.code === 'send_unrecorded') {
        if (!sendingPdf && agentId) clearDraft(agentId, id)
        if (!sendingPdf) setDraft('')
        setSelection(null)
        setSendError(err.message)
      } else {
        setSendError((err as ApiError).message)
      }
    } finally {
      sendInFlight.current = false
      setBusy(false)
    }
  }

  const conversation = detail?.conversation ?? null
  const messages = detail?.messages ?? []
  const elevated = role === 'admin' || role === 'supervisor'
  const archived = conversation?.status === 'closed'
  const canFinalize = Boolean(conversation && !searchParams.has('message') && !archived && canReply &&
    (elevated || conversation.assigned_agent_id === profile?.id))
  const canSeeNotes = canReadNotes && (elevated || Boolean(profile && conversation?.assigned_agent_id === profile.id))
  const isUnassigned = !archived && conversation?.assigned_agent_id === null
  const canAttach = !archived && canWith(profile, 'ticket.reply')
  const showTransfer = !archived && canReassign
  const supportPending = Boolean(conversation?.escalated_to_id)
  const helpRecipients = agents.filter((agent) => {
    const recipientRole = agent.role_key ?? agent.role
    return recipientRole === 'supervisor' || (role !== 'soporte' && recipientRole === 'admin')
  })

  const showHelp = !archived && canEscalate && !isUnassigned &&
    (elevated || conversation?.assigned_agent_id === profile?.id) && (directHelp || helpRecipients.length > 0)

  async function finalize() {
    if (!conversation || !canFinalize || busy) return
    if (!window.confirm('¿Finalizar esta atención? Se guardará en el historial. Las incidencias pendientes seguirán abiertas.')) return
    setBusy(true)
    setActionError(null)
    try {
      const { data } = await api.post<{ data: { finalized_at: string } }>(`/api/conversations/${id}/finalize`, {
        expected_version: conversation.assignment_version,
        last_message_at: conversation.last_message_at,
      })
      if (currentId.current !== id) return
      setDetail((prev) => prev && ({
        ...prev,
        conversation: { ...prev.conversation, status: 'closed', unread_count: 0, finalized_at: data.finalized_at },
      }))
      setActionsOpen(false)
      setAttachMode(false)
      setInboxItems((previous) => previous.filter((item) => item.id !== id))
      window.dispatchEvent(new Event(CONVERSATION_READ_EVENT))
      toast('Atención finalizada.', 'success')
    } catch (err) {
      if (currentId.current !== id) return
      if (err instanceof ApiError && err.status === 409 && err.code === 'version_conflict') {
        await load()
        setActionError('La atención cambió. Revisa los últimos mensajes antes de finalizar.')
      } else {
        setActionError((err as Error).message)
      }
    } finally {
      setBusy(false)
    }
  }

  const contactName = conversation?.contact?.name?.trim() || conversation?.contact?.whatsapp_number || 'Conversación'
  const contactId = conversation?.contact?.id || conversation?.contact_id
  const canOpenProfile = Boolean(contactId && canWith(profile, 'contact.read'))
  const canStageFile = Boolean(agentId && id && conversation?.id === id && !archived && canReply && !busy &&
    !accessLost && !error && !loading && conversation.assigned_agent_id === agentId)
  function stageFiles(files: File[]) {
    if (!canStageFile || !agentId || !files.length) return
    if (files.length !== 1) {
      setSendError('Adjunta un archivo a la vez.')
      return
    }
    const selected = files[0]
    if (!selected) return
    if (selected.size > 4000000) {
      setSendError('El máximo por archivo es 4 MB.')
      return
    }
    if (!selected.size || !isAcceptedChatFile(selected)) {
      setSendError('Formato no admitido. Elige una imagen, video, audio o PDF.')
      return
    }
    setSelection({ chat: id, agent: agentId, file: selected })
    setSendError(null)
  }

  const hasChatActions = canAttach || showTransfer || showHelp || canFinalize
  const inboxHref = archiveView ? '/inbox?estado=cerradas' : unreadOnly ? '/inbox?unread=1' : '/inbox'

  return (
    <div className="flex h-full min-h-0 min-w-0 gap-3 overflow-hidden">
      <ConversationRail
        items={loadedArchive === archiveView ? inboxItems : []}
        activeId={id}
        loading={failedArchive !== archiveView && loadedArchive !== archiveView}
        error={failedArchive === archiveView}
        search={inboxSearch}
        onSearch={setInboxSearch}
        targetMessage={targetMessage}
        archiveView={archiveView}
        unreadOnly={unreadOnly}
        onClearUnread={() => setSearchParams({})}
        onNew={canReply && canWith(profile, 'contact.read') ? () => setNewConversationOpen(true) : undefined}
      />

      <div className={clsx("relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden", id ? "flex bg-white sm:rounded-2xl" : "hidden xl:flex")}
            data-chat-drop-target
            onDragEnter={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              dragDepth.current += 1
              if (canStageFile) setDraggingChat(id)
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              event.dataTransfer.dropEffect = canStageFile ? 'copy' : 'none'
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(0, dragDepth.current - 1)
              if (!dragDepth.current) setDraggingChat(null)
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              dragDepth.current = 0
              setDraggingChat(null)
              stageFiles(Array.from(event.dataTransfer.files))
            }}>
            {canStageFile && draggingChat === id && (
              <div role="status" className="pointer-events-none absolute inset-2 z-20 grid place-content-center rounded-3xl border-2 border-dashed border-brand-500 bg-white/90 text-center text-brand-800 backdrop-blur-sm">
                <Paperclip aria-hidden="true" size={28} className="mx-auto mb-2" />
                <p className="font-semibold">Suelta el archivo para adjuntarlo</p>
                <p className="text-xs">Máximo 4 MB. No se enviará aún.</p>
              </div>
            )}

        {!id ? (
          <div className="hidden flex-1 place-content-center rounded-2xl bg-white p-6 text-center xl:grid">
            <MessageCircle size={25} className="mx-auto mb-3 text-[#286f76]" />
            <h1 className="font-semibold text-slate-900">Selecciona una conversación</h1>
            <p className="mt-1 text-sm text-slate-500">Elige un chat para ver su historial y responder.</p>
          </div>
        ) : accessLost || error ? (
          <section className="rounded-2xl bg-white p-5" role="status">
            <p className="text-sm text-slate-700">{accessLost ? 'Ya no tienes acceso a esta conversación.' : error}</p>
            {!accessLost && targetMessage && (
              <Link to={`/inbox/${id}${archiveView ? '?estado=cerradas' : unreadOnly ? '?unread=1' : ''}`} className="btn-ghost mt-3">Ver lo más reciente</Link>
            )}
            <Link to={inboxHref} className="btn-ghost mt-3">Volver a conversaciones</Link>
          </section>
        ) : loading || !conversation ? (
          <LoadingSkeleton label="Cargando conversación…" variant="chat" />
        ) : (
          <>
          <header className="chat-header relative z-10 grid shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-start gap-2 px-4 pb-2 pt-3 sm:px-5">
            <div className="flex justify-start">
              <Link to={inboxHref} className="chat-icon-button xl:hidden" aria-label="Volver a conversaciones">
                <ChevronLeft size={25} aria-hidden="true" />
              </Link>
            </div>
            <div className="flex min-w-0 flex-col items-center text-center">
              <span aria-hidden="true" className="chat-contact-avatar">
                {initialsOf(contactName)}
              </span>
              <h1 className="relative -mt-1.5 max-w-full text-base font-semibold text-slate-950">
                {canOpenProfile ? (
                  <Link to={`/contacts/${encodeURIComponent(contactId!)}`} className="chat-name-pill" title="Ver perfil del cliente">
                    <span className="truncate">{contactName}</span>
                    <ChevronRight size={16} className="shrink-0 text-slate-400" aria-hidden="true" />
                  </Link>
                ) : <span className="chat-name-pill"><span className="truncate">{contactName}</span></span>}
              </h1>
              <p className="mt-1 max-w-full truncate text-[11px] text-slate-500">
                {conversation.status !== 'open' ? statusLabel(conversation.status) : conversation.contact?.whatsapp_number ?? 'WhatsApp'}
                {conversation.assigned_agent?.display_name && ` · ${conversation.assigned_agent.display_name}`}
              </p>
              {isUnassigned && (
                <button type="button" onClick={take} disabled={busy} className="mt-1 inline-flex min-h-8 items-center gap-1 rounded-full bg-blue-50 px-3 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50">
                  <Hand size={14} aria-hidden="true" /> Tomar
                </button>
              )}
            </div>
              <div ref={actionsRef} className={clsx("relative flex justify-end", !hasChatActions && "xl:hidden")}>
                <button
                  type="button"
                  ref={actionsButtonRef}
                  aria-label="Acciones de la conversación"
                  title="Acciones de la conversación"
                  aria-expanded={actionsOpen}
                  aria-controls={actionsOpen ? 'conversation-actions' : undefined}
                  onClick={() => {
                    if (!actionsOpen) setExpandedAction(null)
                    setActionsOpen((previous) => !previous)
                  }}
                  className="chat-icon-button"
                >
                  <MoreHorizontal size={20} aria-hidden="true" />
                </button>
                {actionsOpen && (
                  <div
                    id="conversation-actions"
                    role="group"
                    aria-label="Acciones disponibles"
                    className="absolute right-0 top-full z-20 mt-2 max-h-[min(60dvh,calc(var(--chat-visible-height,100dvh)-7rem))] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-[24px] border border-slate-200/70 bg-white/95 p-1.5 shadow-xl backdrop-blur-xl"
                  >
                    <div className="space-y-0.5">
                      <button type="button" aria-label="Detalles" onClick={() => {
                        setActionsOpen(false)
                        setPanelOpen(true)
                      }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-brand-600 xl:hidden">
                        <UserRound size={17} className="shrink-0 text-brand-700" aria-hidden="true" /> Detalles del contacto
                      </button>
                      {showHelp && (
                        <button type="button" disabled={busy || supportPending}
                          aria-label={supportPending ? 'Apoyo solicitado' : 'Solicitar apoyo'}
                          aria-expanded={directHelp ? undefined : expandedAction === 'help'}
                          onClick={() => directHelp ? void askForHelp() : setExpandedAction(expandedAction === 'help' ? null : 'help')}
                          className="group flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-brand-600 disabled:opacity-55">
                          <LifeBuoy size={17} className="shrink-0 text-brand-700" aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium">{supportPending ? 'Apoyo solicitado' : 'Solicitar apoyo'}</span>
                            <span className="block text-xs text-slate-500">{supportPending ? 'En espera de respuesta' : directHelp ? 'Se envía a tu supervisor' : 'No cambia el responsable'}</span>
                          </span>
                          {!directHelp && <ChevronDown size={14} aria-hidden="true" />}
                        </button>
                      )}
                      {showHelp && !directHelp && expandedAction === 'help' && (
                        <div className="space-y-1 px-2 pb-1">
                          {agentsLoading && <p role="status" className="px-2 py-1 text-xs text-slate-500">Cargando equipo…</p>}
                          {agentsError && <p role="status" className="px-2 py-1 text-xs text-red-700">No se pudo cargar el equipo. Cierra y vuelve a abrir esta opción.</p>}
                          {helpRecipients.map((agent) => (
                            <button key={agent.id} type="button" disabled={busy} onClick={() => void askForHelp(agent.id)}
                              className="btn-ghost min-h-11 w-full justify-start text-sm">
                              {agent.display_name ?? (agent.role_key === 'admin' ? 'Administrador' : 'Supervisor')}
                            </button>
                          ))}
                        </div>
                      )}
                      {showTransfer && (
                        <button type="button" aria-label="Reasignar" aria-expanded={expandedAction === 'transfer'}
                          onClick={() => setExpandedAction(expandedAction === 'transfer' ? null : 'transfer')}
                          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-brand-600">
                          <ArrowRightLeft size={17} className="shrink-0 text-brand-700" aria-hidden="true" />
                          <span className="flex-1">
                            <span className="block font-medium">Reasignar</span>
                            <span className="block text-xs text-slate-500">Cambia el responsable o devuelve a la cola</span>
                          </span>
                          <ChevronDown size={14} aria-hidden="true" />
                        </button>
                      )}
                      {showTransfer && expandedAction === 'transfer' && (
                        <form className="space-y-2 rounded-xl bg-slate-50 p-2"
                          onSubmit={(event) => {
                            event.preventDefault()
                            if (ownerChoice === '__unassign__') void reassign(null)
                            else if (ownerChoice) void reassign(ownerChoice)
                          }}>
                          {agentsLoading && <p role="status" className="text-xs text-slate-500">Cargando equipo…</p>}
                          {agentsError && <p role="status" className="text-xs text-red-700">No se pudo cargar el equipo. Cierra y vuelve a abrir esta opción.</p>}
                          <select value={ownerChoice} onChange={(e) => setOwnerChoice(e.target.value)} disabled={busy}
                            className="input min-h-11" aria-label="Reasignar conversación">
                            <option value="">Elige responsable…</option>
                            <option value="__unassign__">Devolver a la cola</option>
                            {agents.filter((agent) => agent.id !== conversation.assigned_agent_id).map((agent) => (
                              <option key={agent.id} value={agent.id}>{agent.display_name ?? agent.id.slice(0, 8)}</option>
                            ))}
                          </select>
                          {ownerChoice && (
                            <>
                              <input data-chat-keyboard-field value={reason} onChange={(e) => setReason(e.target.value)}
                                placeholder="Motivo de la transferencia" className="input min-h-11"
                                aria-label="Motivo de la transferencia" disabled={busy} />
                              <button type="submit" disabled={busy} className="btn-primary min-h-11 w-full text-sm">Transferir</button>
                            </>
                          )}
                        </form>
                      )}
                      {canAttach && (
                        <button type="button" onClick={() => {
                          setAttachMode(true)
                          setActionsOpen(false)
                          actionsButtonRef.current?.focus()
                        }} disabled={attachMode || messages.length === 0}
                          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-slate-50 focus-visible:outline-brand-600 disabled:opacity-55">
                          <Paperclip size={17} className="shrink-0 text-brand-700" aria-hidden="true" />
                          Adjuntar incidencia
                        </button>
                      )}
                    </div>
                    {canFinalize && (
                      <div className="mt-1 border-t border-slate-100 pt-1">
                        <button type="button" onClick={() => void finalize()} disabled={busy} aria-label="Finalizar atención"
                          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-brand-600 disabled:opacity-55">
                          <CircleCheck size={17} className="shrink-0 text-brand-700" aria-hidden="true" />
                          <span>
                            <span className="block font-medium">Finalizar atención</span>
                            <span className="block text-xs text-slate-500">Conserva el hilo en el historial</span>
                          </span>
                        </button>
                      </div>
                    )}
                    {actionError && <p className="px-2 py-1 text-sm text-red-700" role="alert">{actionError}</p>}
                  </div>
                )}
              </div>
          </header>

          <section className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
            {attachMode && (
              <div className="flex shrink-0 flex-wrap items-center gap-2 bg-[#f3f7f8] px-4 py-3">
                <span className="text-xs font-medium text-brand-800">
                  {selectedMessages.size} seleccionado
                  {selectedMessages.size === 1 ? '' : 's'}
                </span>
                <input
                  data-chat-keyboard-field
                  value={attachTicket}
                  onChange={(e) => setAttachTicket(e.target.value)}
                  placeholder="UUID del ticket"
                  className="input flex-1 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => void attachSelected()}
                  disabled={busy || !attachTicket || selectedMessages.size === 0}
                  className="btn-primary text-xs"
                >
                  Adjuntar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAttachMode(false)
                    setSelectedMessages(new Set())
                    setAttachTicket('')
                  }}
                  className="btn-ghost text-xs"
                >
                  Cancelar
                </button>
              </div>
            )}
            {attachError && <p className="shrink-0 px-4 pt-3 text-xs text-red-700" role="alert">{attachError}</p>}

            {targetMessage && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3">
                <span className="text-xs font-medium text-slate-600">Resultado de búsqueda</span>
                <Link to={`/inbox/${id}${archiveView ? '?estado=cerradas' : unreadOnly ? '?unread=1' : ''}`} className="btn-ghost min-h-11 text-xs">
                  Ver lo más reciente
                </Link>
              </div>
            )}
            <MessageHistory key={detailKey} messages={messages} attachMode={attachMode}
              targetMessage={targetMessage} selectedMessages={selectedMessages} onToggle={toggleMessage} onForward={canReply && canReadNotes ? chooseForward : undefined} />
          </section>

          {archived && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 px-3 py-2 text-xs text-slate-600">
              <p role="status">Atención finalizada. El historial es de solo lectura.</p>
              {originId && originId !== id && (
                <Link className="min-h-8 content-center font-medium text-brand-800 underline" to={`/inbox/${encodeURIComponent(originId)}`}>
                  Volver a la atención actual
                </Link>
              )}
            </div>
          )}
          {canReply && !archived && (
            <section className="shrink-0 bg-white px-3 pb-3 pt-2 sm:px-5">
              {file && (
                <div className="mb-2 ml-14 flex min-w-0 items-center gap-2 rounded-2xl bg-slate-100 px-3 py-2 text-xs text-slate-600">
                  <Paperclip size={15} className="shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <button type="button" onClick={() => setSelection(null)} className="shrink-0 font-semibold text-slate-700">Quitar</button>
                </div>
              )}
              <div className="flex min-w-0 items-end gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                  className="chat-icon-button shrink-0"
                  aria-label="Adjuntar imagen, video, audio o PDF"
                  title="Adjuntar imagen, video, audio o PDF (máximo 4 MB)"
                  aria-describedby="conversation-attachment-limit"
                >
                  <Plus size={25} aria-hidden="true" />
                </button>
                <span id="conversation-attachment-limit" className="sr-only">Máximo 4 MB por archivo</span>
                <input
                  ref={fileInputRef}
                  className="hidden"
                  type="file"
                  accept="image/jpeg,image/png,video/mp4,audio/mpeg,audio/mp4,audio/ogg,audio/aac,audio/amr,application/pdf,.pdf"
                  disabled={busy}
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? [])
                    event.target.value = ''
                    stageFiles(files)
                  }}
                />
                <div className="chat-composer-shell flex min-w-0 flex-1 items-end gap-1 rounded-[24px] border border-slate-200 bg-white pl-2 pr-1">
                  <div className="min-w-0 flex-1">
                    <ChatComposer value={draft} readOnly={busy} onChange={updateDraft} onSend={send} />
                  </div>
                  <button
                    type="button"
                    onClick={send}
                    disabled={busy || (!draft.trim() && !file)}
                    aria-label={sendInFlight.current ? 'Enviando…' : sendingPdf ? 'Enviar PDF' : 'Enviar'}
                    title={sendingPdf ? 'Enviar PDF' : 'Enviar mensaje'}
                    className="mb-1 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#0875dc] text-white transition-colors hover:bg-[#0062c6] focus-visible:outline-brand-600 disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    <ArrowUp size={23} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {!isUnassigned && (elevated || conversation.assigned_agent_id === agentId) && (
                <button type="button" className="mt-2 ml-14 text-xs font-semibold text-brand-700 underline"
                  onClick={() => setTemplateOpen(true)} disabled={busy}>Usar plantilla de WhatsApp</button>
              )}
              {sendingPdf && draft.trim() && (
                <p className="mt-2 px-2 text-xs text-slate-600">El PDF se envía por separado. Tu texto quedará en el campo.</p>
              )}
              {sendError && (
                <p className="mt-2 px-2 text-sm text-red-700" aria-live="polite">
                  {sendError}
                </p>
              )}
            </section>
          )}
        </>
        )}
      </div>

      {newConversationOpen && <NewConversationDialog close={() => setNewConversationOpen(false)} canCreate={canWith(profile, 'contact.create')} />}
      {templateOpen && id && conversation && !archived && !accessLost &&
        <StartTemplateDialog key={`template:${id}`} id={id} close={() => setTemplateOpen(false)} sent={(message) => {
          setTemplateOpen(false)
          setDetail(prev => prev?.conversation.id === id ? { ...prev, messages: mergeConversationMessages(prev.messages, [message]) } : prev)
        }} />}
      {forwardMessage && forwardMessage.conversation_id === id && !accessLost && agentId &&
        <ForwardDialog key={`forward:${forwardMessage.id}`} message={forwardMessage} close={() => setForwardMessage(null)} agentId={agentId} elevated={elevated} />}
      {!id && (
        <aside className="hidden w-[280px] shrink-0 rounded-2xl bg-white p-5 xl:block">
          <h2 className="font-semibold text-slate-900">Detalles del contacto</h2>
          <p className="mt-1 text-sm text-slate-500">Aquí verás el cliente, sus incidencias y las notas internas.</p>
        </aside>
      )}
      {id && conversation && !accessLost && !error && <ConversationDetailPanel
        key={id}
        conversation={conversation}
        conversationId={id}
        canReadIncidents={canReadIncidents}
        archived={archived}
        originId={archived ? originId : id}
        canLinkExisting={canCreateIncidents && (archived || canSeeNotes)}
        canCreateIncidents={canCreateIncidents && !archived}
        canUnlinkIncidents={canUnlinkIncidents && !archived}
        canReadNotes={canSeeNotes}
        canCreateNotes={canCreateNotes && canSeeNotes && !archived}
        open={panelOpen}
        onClose={() => {
          setPanelOpen(false)
          // The menu remains the stable focus target when the panel closes.
          actionsButtonRef.current?.focus()
        }}
      />}
    </div>
  )
}

const ACCEPTED_CHAT_TYPES = new Set('image/jpeg,image/png,video/mp4,audio/mpeg,audio/mp4,audio/ogg,audio/aac,audio/amr,application/pdf'.split(','))
function isAcceptedChatFile(file: File): boolean {
  return ACCEPTED_CHAT_TYPES.has(file.type) ||
    ((!file.type || file.type === 'application/octet-stream') && /\.pdf$/i.test(file.name))
}
const FOLLOW_DISTANCE_PX = 48
const TIMESTAMP_WIDTH = 112


const MessageHistory = memo(function MessageHistory({
  messages, attachMode, selectedMessages, onToggle, targetMessage, onForward,
}: {
  messages: ConversationMessage[]
  attachMode: boolean
  selectedMessages: Set<string>
  onToggle: (id: string) => void
  targetMessage: string | null
  onForward?: (message: ConversationMessage) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const targetRef = useRef<HTMLLIElement>(null)
  const followingLatest = useRef(!targetMessage)
  const swipe = useRef<{ pointer: number; x: number; y: number; horizontal: boolean } | null>(null)
  const [timestampsVisible, setTimestampsVisible] = useState(false)
  function setReveal(distance: number) {
    viewportRef.current?.style.setProperty('--timestamp-reveal', `${distance}px`)
  }
  function finishSwipe() {
    swipe.current = null
    setReveal(timestampsVisible ? TIMESTAMP_WIDTH : 0)
  }

  const targetLoaded = targetMessage !== null && messages.some(({ id }) => id === targetMessage)
  const lastMessageId = messages.at(-1)?.id

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const target = targetRef.current
    if (!viewport || !target || !targetLoaded) return
    const bounds = target.getBoundingClientRect()
    const offset = bounds.top - viewport.getBoundingClientRect().top
    viewport.scrollTop += offset - Math.max(16, (viewport.clientHeight - bounds.height) / 2)
    target.focus({ preventScroll: true })
  }, [targetLoaded])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (viewport && !targetMessage && followingLatest.current) viewport.scrollTop = viewport.scrollHeight
  }, [lastMessageId, targetMessage])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const list = listRef.current
    if (!viewport || !list || targetMessage || typeof ResizeObserver === 'undefined') return
    // Attachments and viewport changes can move the bottom after rendering.
    const observer = new ResizeObserver(() => {
      if (followingLatest.current) viewport.scrollTop = viewport.scrollHeight
    })
    observer.observe(list)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [targetMessage])

  return (
    <>
      {messages.length > 0 && (
        <div className="flex shrink-0 justify-end px-4 sm:px-5">
          <button type="button" aria-label="Mostrar horas exactas de los mensajes" aria-pressed={timestampsVisible}
            title="Mostrar horas exactas" className="rounded-full px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 focus-visible:outline-brand-600"
            onClick={() => {
              setTimestampsVisible(!timestampsVisible)
              setReveal(timestampsVisible ? 0 : TIMESTAMP_WIDTH)
            }}>
            <Clock size={16} aria-hidden="true" />
          </button>
        </div>
      )}
    <div
      ref={viewportRef}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse' || timestampsVisible || !event.isPrimary) return
        swipe.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false }
      }}
      onPointerMove={(event) => {
        const start = swipe.current
        if (!start || start.pointer !== event.pointerId) return
        const dx = start.x - event.clientX
        const dy = Math.abs(start.y - event.clientY)
        if (!start.horizontal) {
          if (dy > 10 && dy >= Math.abs(dx)) { swipe.current = null; return }
          if (dx < 10 || dx <= dy * 1.5) return
          start.horizontal = true
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
        setReveal(Math.min(TIMESTAMP_WIDTH, Math.max(0, dx)))
      }}
      onPointerUp={finishSwipe}
      onPointerCancel={finishSwipe}
      onLostPointerCapture={(event) => {
        // Touch implicitly captures its initial child; taking capture on the
        // viewport emits a bubbling lostpointercapture from that child.
        // Only reset when the viewport itself loses capture.
        if (event.target === event.currentTarget) finishSwipe()
      }}
      onScroll={({ currentTarget }) => {
        followingLatest.current = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= FOLLOW_DISTANCE_PX
      }}
      className="chat-timestamp-viewport min-h-0 flex-1 overflow-y-auto overscroll-contain"
    >
      <ol ref={listRef} aria-label="Historial de mensajes" className="chat-timestamp-list flex min-h-full flex-col px-4 pb-4 pt-2 sm:px-5">
        {messages.length === 0 ? (
          <li className="m-auto text-center text-sm text-slate-500">
            Aún no hay mensajes.
            <br />
            Cuando llegue uno, aparecerá aquí.
          </li>
        ) : messages.map((message, index) => (
          <Bubble
            key={message.id}
            message={message}
            startsGroup={!sameMessageGroup(messages[index - 1], message)}
            endsGroup={!sameMessageGroup(message, messages[index + 1])}
            attachMode={attachMode}
            selected={selectedMessages.has(message.id)}
            onToggle={() => onToggle(message.id)}
            onForward={onForward ? () => onForward(message) : undefined}
            targetRef={message.id === targetMessage ? targetRef : undefined}
          />
        ))}
      </ol>
    </div>
    </>
  )
})

// Adjacent messages of the same speaker within five minutes share a visual group.
function sameMessageGroup(previous: ConversationMessage | undefined, next: ConversationMessage | undefined): boolean {
  if (!previous || !next || previous.direction !== next.direction) return false
  const gap = new Date(next.created_at).getTime() - new Date(previous.created_at).getTime()
  return gap >= 0 && gap <= 5 * 60_000
}

const deliveryLabels = { queued: 'En cola', sent: 'Enviado', delivered: 'Entregado', read: 'Leído', failed: 'No enviado' }

function Bubble({
  message,
  startsGroup,
  endsGroup,
  attachMode,
  selected,
  onToggle,
  targetRef,
  onForward,
}: {
  message: ConversationMessage
  startsGroup: boolean
  endsGroup: boolean
  attachMode?: boolean
  selected?: boolean
  onToggle?: () => void
  targetRef?: React.Ref<HTMLLIElement>
  onForward?: () => void
}) {
  const isInbound = message.direction === 'in'
  return (
    <li
      ref={targetRef}
      tabIndex={targetRef ? -1 : undefined}
      data-search-target={targetRef ? message.id : undefined}
      className={clsx(
        'chat-timestamp-row relative flex flex-col gap-0.5',
        startsGroup ? 'mt-4 first:mt-auto' : 'mt-1',
        isInbound ? 'items-start' : 'items-end',
        targetRef && 'rounded-lg bg-amber-50 outline outline-2 outline-amber-400',
      )}
    >
      <time aria-hidden="true" className="chat-exact-timestamp" dateTime={message.created_at}>
        {Date.now() - new Date(message.created_at).getTime() >= 86_400_000 && (
          <span>{format(new Date(message.created_at), 'dd/MM/yy')}</span>
        )}
        <span>{format(new Date(message.created_at), 'HH:mm')}</span>
      </time>
      {attachMode && (
        <label className="inline-flex min-h-7 items-center gap-1 text-xs text-brand-700">
          <input type="checkbox" checked={Boolean(selected)} onChange={onToggle}
            className="accent-brand-600" aria-label="Seleccionar mensaje para adjuntar" />
          Seleccionar
        </label>
      )}
      <span className="sr-only">{isInbound ? 'Cliente' : 'Nosotros'}</span>
      <div
        className={clsx(
          'chat-bubble relative min-w-0 max-w-[82%] rounded-[22px] px-3.5 py-2 text-base leading-[1.4] whitespace-pre-wrap [overflow-wrap:anywhere]',
          isInbound ? 'chat-incoming' : 'chat-outgoing',
          endsGroup && 'chat-bubble-tail',
          attachMode && selected && 'ring-2 ring-brand-400',
        )}
      >
        {message.body ? splitChatLinks(message.body).map(({ text, href }, index) => href ? (
          <a
            key={index}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-2 [overflow-wrap:anywhere]"
          >
            {text}<span className="sr-only"> (abre en una pestaña nueva)</span>
          </a>
        ) : text) : (!message.media_urls?.length && '(sin contenido)')}
        {message.media_urls?.map((_, i) => <ChatMedia key={message.id + ':' + i} messageId={message.id} index={i} />)}
      </div>
      {onForward && !attachMode && ((message.body?.trim()) || message.media_urls?.length) && (
        <button type="button" className="flex min-h-8 items-center gap-1 px-2 text-xs text-slate-500 hover:text-brand-700" onClick={onForward}
          aria-label="Reenviar mensaje"><Forward size={14} aria-hidden="true" /> Reenviar</button>
      )}
      <div className={clsx(
        'max-w-[82%] px-1 text-[11px] text-slate-500',
        !endsGroup && message.twilio_status !== 'failed' && 'sr-only',
      )}>
        {message.twilio_status && <span className={clsx('font-medium', message.twilio_status === 'failed' && 'text-red-700')}>
          {deliveryLabels[message.twilio_status]} · </span>}
        <time dateTime={message.created_at} title={new Date(message.created_at).toLocaleString('es-MX')}>
          {formatDistanceToNow(new Date(message.created_at), { addSuffix: true, locale: es })}
          <span className="sr-only"> · {new Date(message.created_at).toLocaleString('es-MX')}</span>
        </time>
      </div>
    </li>
  )
}

/**
 * The mirror shares the same width, padding and wrapping as the textarea.
 * It grows for both line breaks and wrapped text, while the grid keeps the
 * editable field capped at four lines. Beyond that the textarea scrolls.
 */
function ChatComposer({ value, readOnly, onChange, onSend }: {
  value: string
  readOnly: boolean
  onChange: (value: string) => void
  onSend: () => Promise<void>
}) {
  const composing = useRef(false)
  const shared = 'col-start-1 row-start-1 min-h-10 min-w-0 border-0 px-2 py-2 text-base !leading-6 [overflow-wrap:break-word]'
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] [grid-template-rows:fit-content(7rem)]">
      <div
        aria-hidden="true"
        className={clsx(shared, 'invisible max-h-28 overflow-hidden whitespace-pre-wrap')}
      >
        {value + ' '}
      </div>
      <textarea
        data-chat-composer
        aria-label="Escribe tu respuesta"
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        onCompositionStart={() => { composing.current = true }}
        onCompositionEnd={() => { composing.current = false }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || readOnly || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
              composing.current || event.nativeEvent.isComposing || event.keyCode === 229 ||
              !window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return
          event.preventDefault()
          if (!event.repeat) void onSend()
        }}
        rows={1}
        placeholder="Escribe tu respuesta…"
        className={clsx(shared, 'block h-full max-h-28 w-full resize-none overflow-y-auto bg-transparent text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-0')}
      />
    </div>
  )
}

function ConversationRail({
  items,
  activeId,
  loading,
  error,
  search,
  onSearch,
  targetMessage,
  archiveView,
  unreadOnly,
  onClearUnread,
  onNew,
}: {
  items: Conversation[]
  activeId: string
  loading: boolean
  error: boolean
  search: string
  onSearch: (value: string) => void
  targetMessage: string | null
  archiveView: boolean
  unreadOnly: boolean
  onClearUnread: () => void
  onNew?: () => void
}) {
  const query = search.trim()
  const visible = items.filter((item) =>
    (item.status === 'closed') === archiveView && (!unreadOnly || item.unread_count > 0 || item.id === activeId))

  return (
    <aside className={clsx('conversation-rail min-h-0 shrink-0 flex-col overflow-hidden rounded-none bg-white sm:rounded-2xl xl:flex xl:w-[260px]', activeId ? 'hidden' : 'flex w-full')}>
      <header className="shrink-0 px-4 pb-3 pt-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 xl:text-sm xl:font-semibold xl:tracking-normal">Conversaciones</h2>
          <div className="flex items-center gap-1">
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{items.length}</span>
            {onNew && <button type="button" onClick={onNew} aria-label="Nueva conversación" title="Nueva conversación" className="chat-icon-button"><Plus size={20} aria-hidden="true" /></button>}
          </div>
        </div>
        {!query && (
          <nav aria-label="Estado de las conversaciones" className="relative mt-2 grid grid-cols-2 px-1 text-xs font-medium">
            <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-1 rounded-full bg-slate-100 ring-1 ring-inset ring-slate-200/60" />
            {([['/inbox', 'Abiertas', !archiveView], ['/inbox?estado=cerradas', 'Cerradas', archiveView]] as const).map(([href, label, selected]) => (
              <Link key={href} to={href} aria-current={selected ? 'page' : undefined}
                className="group relative grid min-h-11 min-w-0 items-center rounded-full px-0.5 focus-visible:outline-brand-600">
                <span className={clsx('grid min-h-7 place-items-center rounded-full px-2 text-center transition-colors',
                  selected ? 'bg-white font-semibold text-brand-800 shadow-sm' : 'text-slate-600 group-hover:bg-white/60')}>
                  {label}
                </span>
              </Link>
            ))}
          </nav>
        )}
        {unreadOnly && !query && (
          <div className="mt-3 flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#246c72]">Sin leer</span>
            <button type="button" onClick={onClearUnread} className="btn-ghost min-h-11">Quitar filtro</button>
          </div>
        )}
        <label className="mt-3 flex min-h-12 items-center gap-2 rounded-[34px] bg-[#f2f2f7] px-4 py-2 text-slate-500 focus-within:ring-2 focus-within:ring-[#9ec8cb] xl:min-h-0 xl:rounded-xl xl:bg-slate-50 xl:px-3">
          <Search size={15} />
          <input
            type="search"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            maxLength={MESSAGE_SEARCH_MAX_LENGTH}
            className="min-w-0 flex-1 bg-transparent text-base text-slate-700 outline-none placeholder:text-slate-500 xl:text-xs"
            placeholder="Buscar cliente o mensaje"
            aria-label="Buscar clientes o mensajes"
          />
        </label>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {query.length === 1 ? (
          <p className="px-3 py-4 text-xs text-slate-500">Escribe al menos dos caracteres.</p>
        ) : query ? (
          <MessageSearchResults key={query} query={query} activeId={activeId} targetId={targetMessage} unreadOnly={unreadOnly} />
        ) : loading ? (
          <LoadingSkeleton label="Cargando conversaciones…" variant="list" />
        ) : error && items.length === 0 ? (
          <p className="px-3 py-4 text-xs text-red-700">No se pudo cargar la bandeja.</p>
        ) : visible.length === 0 ? (
          <p className="px-3 py-4 text-xs text-slate-500">{archiveView ? 'No hay conversaciones cerradas.' : 'No hay conversaciones abiertas.'}</p>
        ) : (
          visible.map((item) => {
            const name = item.contact?.name || item.contact?.whatsapp_number || 'Sin cliente'
            const listDate = archiveView ? item.finalized_at ?? item.last_message_at : item.last_message_at
            return (
              <Link
                key={item.id}
                to={`/inbox/${item.id}${archiveView ? '?estado=cerradas' : unreadOnly ? '?unread=1' : ''}`}
                aria-current={item.id === activeId ? 'page' : undefined}
                className={clsx(
                  'conversation-list-row relative flex min-h-[86px] items-start gap-2 border-b border-slate-100 px-3 py-3 transition-colors xl:mb-1 xl:min-h-0 xl:gap-3 xl:rounded-xl xl:border-0',
                  item.id === activeId ? 'bg-[#fbede5]' : 'hover:bg-slate-50',
                )}
              >
                <span
                  aria-hidden="true"
                  data-conversation-avatar
                  className="hidden h-9 w-9 shrink-0 place-items-center rounded-full bg-[#e7f2f2] text-xs font-semibold text-[#286f76] xl:grid"
                >
                  {initialsOf(name)}
                </span>
                <span aria-hidden="true" className={clsx('mt-2.5 size-2.5 shrink-0 rounded-full xl:hidden', !archiveView && item.unread_count > 0 ? 'bg-[#2f7f85]' : 'invisible')} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-base font-semibold text-slate-900 xl:text-xs xl:text-slate-800">{name}</span>
                    <span className="shrink-0 text-xs text-slate-500 xl:text-[10px] xl:text-slate-400">
                      {listDate && <>
                        <span className="xl:hidden">{format(new Date(listDate), isToday(new Date(listDate)) ? 'HH:mm' : 'dd/MM/yy')}</span>
                        <span className="hidden xl:inline">{formatDistanceToNow(new Date(listDate), { addSuffix: true, locale: es })}</span>
                      </>}
                    </span>
                  </span>
                  <span className="mt-0.5 block line-clamp-2 break-words text-sm leading-5 text-slate-500 xl:mt-1 xl:line-clamp-none xl:truncate xl:text-[11px] xl:leading-4">
                    {previewSnippet(item.last_message_preview, 120)}
                  </span>
                  <span className="mt-1.5 flex items-center gap-1 text-xs text-slate-500 xl:mt-1 xl:text-[10px] xl:text-slate-400">
                    <MessageCircle size={10} className="hidden xl:block" />
                    {item.assigned_agent?.display_name ??
                      (item.assigned_agent_id ? 'Asignada' : 'Sin asignar')}
                    {!archiveView && item.unread_count > 0 && (
                      <span className="ml-auto rounded-full bg-[#2f7f85] px-1.5 text-white" title="Mensajes sin leer">
                        <span className="sr-only">Mensajes sin leer: </span>{item.unread_count}
                      </span>
                    )}
                  </span>
                </span>
                <ChevronRight size={16} aria-hidden="true" className="mt-1 shrink-0 text-slate-300 xl:hidden" />
              </Link>
            )
          })
        )}
      </div>
    </aside>
  )
}

function initialsOf(name: string | null | undefined) {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?'
}

function statusLabel(status: Conversation['status']) {
  return status === 'open' ? 'Abierta' : status === 'pending' ? 'Pendiente' : 'Finalizada'
}

function ChatMedia({ messageId, index }: { messageId: string; index: number }) {
  const [asset, setAsset] = useState<{ url: string; type: string; name: string } | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let url = ''
    apiFetchRaw(`/api/messages/${messageId}/media/${index}`, { signal: controller.signal })
      .then(({ blob, contentType, contentDisposition }) => {
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        const type = contentType.split(';')[0]?.trim() ?? ''
        const subtype = type.split('/')[1] ?? ''
        const fallbackExtension = subtype === 'jpeg' ? 'jpg' : subtype === 'mpeg' ? 'mp3'
          : /^[a-z0-9]{2,5}$/.test(subtype) ? subtype : 'bin'
        const name = /filename="([a-zA-Z0-9._-]+)"/.exec(contentDisposition ?? '')?.[1]
          ?? `adjunto-${index + 1}.${fallbackExtension}`
        setAsset({ url, type, name })
      }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [messageId, index])
  if (!asset) return <span>{failed ? 'Archivo no disponible' : 'Cargando archivo…'}</span>
  const preview = asset.type.startsWith('image/')
    ? <img className="max-h-72 rounded-lg" src={asset.url} alt="Imagen de la conversación" />
    : asset.type.startsWith('video/')
      ? <video className="max-h-72 max-w-full" src={asset.url} controls />
      : asset.type.startsWith('audio/')
        ? <audio className="max-w-full" src={asset.url} controls />
        : <span>{asset.type === 'application/pdf' ? 'Documento PDF' : 'Archivo adjunto'}</span>
  return (
    <div className="mt-1 flex flex-col items-start gap-1">
      {preview}
      <a className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-md px-1 text-xs font-medium underline underline-offset-2"
        href={asset.url} download={asset.name} aria-label={`Descargar ${asset.name}`}>
        <Download size={15} aria-hidden="true" /> Descargar
      </a>
    </div>
  )
}
