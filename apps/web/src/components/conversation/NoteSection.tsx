import { useEffect, useRef, useState } from 'react'
import { formatDistanceToNow } from 'date-fns'
import { es } from 'date-fns/locale'
import { api, ApiError } from '@/lib/api'
import type { ConversationNote } from '@/lib/conversations'
import { useConversationSection } from './useConversationSection'

/**
 * Notas internas — the team's own annotations about the chat.
 *
 * A note NEVER becomes a WhatsApp message: it is written to `notes`, a
 * different mailbox than `messages`. The button says «+ Añadir» and opens
 * the form; saving writes the note, updates THIS section and returns the
 * focus to the button. If the save fails, what was written stays in the box
 * so it can be retried.
 */

export interface NoteSectionProps {
  conversationId: string
  /** The actor may read the notes of the chat. */
  canRead: boolean
  /** The actor may write a note. */
  canCreate: boolean
}

export function NoteSection({ conversationId, canRead, canCreate }: NoteSectionProps) {
  const section = useConversationSection<ConversationNote>({
    conversationId,
    enabled: canRead,
    path: `/api/conversations/${conversationId}/notes`,
  })

  const [open, setOpen] = useState(false)
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // The form opens with the focus inside it: the operator can type right
  // away, without hunting for the field with the mouse.
  useEffect(() => {
    if (open) textareaRef.current?.focus()
  }, [open])

  if (!canRead) return null

  async function save() {
    if (!body.trim()) return
    setSaving(true)
    setSaveError(null)
    try {
      const res = await api.post<{ data: ConversationNote }>(
        `/api/conversations/${conversationId}/notes`,
        { body },
      )
      section.prepend(res.data)
      setBody('')
      setOpen(false)
      // The focus goes back to the button that opened the form.
      addButtonRef.current?.focus()
    } catch (err) {
      // What was written stays: the note can be retried without retyping it.
      setSaveError((err as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="notas" className="space-y-2 rounded-xl bg-[#f0f7f7] p-3">
      <header className="flex items-center justify-between gap-2">
        <h3 id="notas" className="flex items-center gap-2 font-semibold">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            className="h-4 w-4"
          >
            <rect x="5" y="10" width="14" height="11" rx="2" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
          Notas internas
        </h3>
        {canCreate && (
          <button
            type="button"
            ref={addButtonRef}
            data-action="crear-nota"
            aria-label="Añadir nota interna"
            onClick={() => {
              setSaveError(null)
              setOpen(true)
            }}
            className="min-h-11 rounded-lg px-2 text-sm font-semibold text-cyan-800 hover:bg-cyan-50 focus-visible:ring-2 focus-visible:ring-cyan-600 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <span aria-hidden="true">+</span> Añadir
          </button>
        )}
      </header>

      <p className="text-xs font-medium text-slate-600">Solo equipo</p>

      {section.loading ? (
        <p className="text-sm text-slate-500">Cargando notas…</p>
      ) : section.error ? (
        <p className="text-sm text-red-700" role="alert">
          {section.error}
        </p>
      ) : section.items.length === 0 ? (
        <p className="text-sm text-slate-500">Aún no hay notas internas</p>
      ) : (
        <ol className="mt-2 space-y-4">
          {section.items.map((note) => (
            <li key={note.id} className="rounded-lg bg-white px-3 py-2">
              <p className="whitespace-pre-wrap break-words text-sm leading-6">{note.body}</p>
              <p className="mt-1 text-xs text-slate-600">
                {note.author?.display_name?.trim() || 'Equipo'} ·{' '}
                {formatDistanceToNow(new Date(note.created_at), { addSuffix: true, locale: es })}
              </p>
            </li>
          ))}
        </ol>
      )}

      {open && canCreate && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <label htmlFor="nota-interna" className="sr-only">
            Nota interna
          </label>
          <textarea
            id="nota-interna"
            ref={textareaRef}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={3}
            placeholder="Anota lo que el equipo debe saber…"
            className="input text-sm"
          />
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
              disabled={saving || !body.trim()}
            >
              {saving ? 'Guardando…' : 'Guardar nota'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
