import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import clsx from 'clsx'
import type { Conversation } from '@/lib/conversations'
import { IncidentSection } from './IncidentSection'
import { ClosedConversationHistory } from './ClosedConversationHistory'
import { NoteSection } from './NoteSection'

/**
 * El panel de detalle del chat.
 *
 * En escritorio es una columna a la derecha del hilo. En pantallas estrechas
 * se abre desde «Detalle del contacto» y se cierra con «Volver al chat».
 *
 * El chat NO se desmonta al abrir el panel: por eso el borrador y la
 * posición de lectura sobreviven sin guardar nada a mano.
 *
 * La jerarquía es azul marino sobre blanco, las secciones se separan por
 * espacio (nada de bordes, divisores ni sombras) y el foco del teclado se
 * mantiene visible.
 */

export interface ConversationDetailPanelProps {
  archived?: boolean
  originId?: string
  canLinkExisting?: boolean
  conversation: Conversation | null
  conversationId: string
  canReadIncidents: boolean
  canCreateIncidents: boolean
  canUnlinkIncidents: boolean
  canReadNotes: boolean
  canCreateNotes: boolean
  /** En móvil: el panel está abierto como superposición. */
  open: boolean
  /** En móvil: volver al chat. */
  onClose: () => void
}

/** «LM» para «Lucía Martínez». */
function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const letters = parts.slice(0, 2).map((p) => p.charAt(0).toUpperCase())
  return letters.join('')
}

/** The elements the keyboard can reach inside the panel. */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function ConversationDetailPanel({
  conversation,
  conversationId,
  canReadIncidents,
  canCreateIncidents,
  canUnlinkIncidents,
  canReadNotes,
  canCreateNotes,
  archived,
  originId,
  canLinkExisting,
  open,
  onClose,
}: ConversationDetailPanelProps) {
  const panelRef = useRef<HTMLElement>(null)
  const backButtonRef = useRef<HTMLButtonElement>(null)
  const [desktop, setDesktop] = useState(() => typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 1280px)').matches)
  const [shown, setShown] = useState(open || desktop)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 1280px)')
    const update = () => setDesktop(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  // Load on demand on phones; preserve forms when the drawer is closed.
  useEffect(() => { if (open || desktop) setShown(true) }, [open, desktop])

  // Al abrirse, el foco entra al panel; al cerrarse, la página lo devuelve
  // al botón que lo abrió.
  useEffect(() => {
    if (open) backButtonRef.current?.focus()
  }, [open])

  /**
   * El foco no se escapa del panel abierto: es una superposición, y lo que
   // queda debajo no debe recibir el tabulador.
   */
  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    if (!panel) return

    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Tab') return
      const nodes = Array.from(panel!.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      )
      if (nodes.length === 0) return
      const first = nodes[0]!
      const last = nodes[nodes.length - 1]!
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!open && !desktop && !shown) return null

  const contact = conversation?.contact ?? null
  const contactName = contact?.name?.trim() || contact?.whatsapp_number || 'Cliente'
  const subtitle = ['Cliente', contact?.country?.trim() || contact?.whatsapp_number]
    .filter(Boolean)
    .join(' · ')
  const responsible =
    conversation?.assigned_agent?.display_name?.trim() || 'Sin asignar'

  return (
    <aside
      ref={panelRef}
      aria-labelledby="detalle"
      className={clsx(
        'w-full space-y-5 rounded-2xl bg-white p-5 text-[#062A63]',
        'xl:h-full xl:min-h-0 xl:w-[280px] xl:shrink-0 xl:overflow-y-auto xl:overscroll-contain',
        open
          ? 'fixed inset-0 z-40 overflow-y-auto xl:static xl:z-auto'
          : 'hidden xl:block',
      )}
    >
      {open && (
        <button
          type="button"
          ref={backButtonRef}
          onClick={onClose}
          className="-ml-2 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-cyan-800 hover:bg-cyan-50 focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:ring-offset-2 focus-visible:outline-none xl:hidden"
        >
          <ArrowLeft size={16} />
          Volver al chat
        </button>
      )}

      <h2 id="detalle" className="text-lg font-semibold">
        Detalle del contacto
      </h2>

      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="grid h-11 w-11 place-items-center rounded-full bg-cyan-50 font-semibold"
        >
          {initialsOf(contact?.name)}
        </span>
        <div className="min-w-0">
          <p className="truncate font-semibold">{contactName}</p>
          <p className="text-sm text-slate-600">{subtitle}</p>
        </div>
      </div>

      <dl className="flex justify-between gap-3 text-sm">
        <dt className="text-slate-600">Responsable</dt>
        <dd className="truncate font-medium">{responsible}</dd>
      </dl>

      {contact?.id && <ClosedConversationHistory key={archived ? 'closed' : 'active'} conversationId={conversationId} originId={originId ?? ''} />}

      <IncidentSection
        conversationId={conversationId}
        canRead={canReadIncidents}
        canCreate={canCreateIncidents}
        canUnlink={canUnlinkIncidents}
        archived={archived}
        canLinkExisting={canLinkExisting}
      />

      <NoteSection
        conversationId={conversationId}
        canRead={canReadNotes}
        canCreate={canCreateNotes}
      />
    </aside>
  )
}
