import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '@/lib/api'
import type { Conversation, ConversationContact, ConversationMessage } from '@/lib/conversations'

function Popup({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); close() }}
    className="m-auto w-[min(92vw,440px)] max-h-[85dvh] overflow-auto rounded-[24px] bg-white p-5 shadow-xl backdrop:bg-black/30">
    <div className="mb-4 flex items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <button type="button" onClick={close} className="btn-ghost min-h-11">Cerrar</button>
    </div>
    {children}
  </dialog>
}

export function NewConversationDialog({ close, canCreate }: { close: () => void; canCreate: boolean }) {
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [contacts, setContacts] = useState<ConversationContact[]>([])
  const [selected, setSelected] = useState<ConversationContact | null>(null)
  const [newContact, setNewContact] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      if (q.trim().length < 2 || newContact) { setContacts([]); return }
      api.get<{ data: ConversationContact[] }>('/api/contacts?limit=30&q=' + encodeURIComponent(q.trim()))
        .then((r) => { if (current) setContacts(r.data) })
        .catch((e: Error) => { if (current) setError(e.message) })
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [q, newContact])
  async function open() {
    if (inFlight.current || (!newContact && !selected)) return
    inFlight.current = true
    setBusy(true); setError('')
    try {
      let contact = selected
      if (newContact) {
        if (!/^\+[1-9]\d{7,14}$/.test(phone.trim())) throw new Error('Incluye el código internacional, por ejemplo +52…')
        contact = (await api.post<{ data: ConversationContact }>('/api/contacts', { name: name.trim(), whatsapp_number: phone.trim() })).data
        setSelected(contact); setNewContact(false); setQ(contact.name ?? contact.whatsapp_number)
      }
      if (!contact) return
      const { data } = await api.post<{ data: Conversation }>('/api/conversations', { contact_id: contact.id })
      close()
      navigate('/inbox/' + encodeURIComponent(data.id))
    } catch (e) { setError((e as Error).message) }
    finally { setBusy(false); inFlight.current = false }
  }
  return <Popup title="Nueva conversación" close={() => { if (!busy) close() }}>
    <p className="mb-3 text-sm text-slate-500">Selecciona a quién deseas escribir. Si no ha escrito en las últimas 24 horas, necesitarás una plantilla aprobada y su autorización.</p>
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void open() }}>
      {newContact ? <>
        <label className="block text-sm">Nombre<input className="input mt-1 w-full" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} disabled={busy} /></label>
        <label className="block text-sm">WhatsApp (con código de país)<input type="tel" className="input mt-1 w-full" required value={phone} onChange={(e) => setPhone(e.target.value)} disabled={busy} placeholder="+52…" /></label>
        <button type="button" className="btn-ghost" onClick={() => setNewContact(false)} disabled={busy}>Buscar un cliente existente</button>
      </> : <>
        <label className="block text-sm">Nombre o teléfono<input type="search" className="input mt-1 w-full" value={q} onChange={(e) => { setQ(e.target.value); setSelected(null); setError(''); setContacts([]) }} disabled={busy} /></label>
        {selected ? <p className="rounded-xl bg-blue-50 p-3 text-sm">{selected.name || selected.whatsapp_number} · {selected.whatsapp_number}</p>
          : contacts.map((contact) => <button key={contact.id} type="button" className="block w-full rounded-xl border p-3 text-left" onClick={() => setSelected(contact)}>
              {contact.name || contact.whatsapp_number}<span className="block text-xs text-slate-500">{contact.whatsapp_number}</span>
            </button>)}
        {canCreate && <button type="button" className="btn-ghost" onClick={() => { setNewContact(true); setSelected(null); setError('') }} disabled={busy}>Añadir una persona nueva</button>}
      </>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" className="btn-primary w-full min-h-11" disabled={busy || (newContact ? !name.trim() || !phone.trim() : !selected)}>Abrir conversación</button>
    </form>
  </Popup>
}

export function StartTemplateDialog({ id, close, sent }: { id: string; close: () => void; sent: (message: ConversationMessage) => void }) {
  const [body, setBody] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [consent, setConsent] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => {
    let current = true
    api.get<{ data: { body: string } | null }>('/api/conversations/start-template')
      .then(({ data }) => { if (current) setBody(data?.body ?? null) })
      .catch((e: Error) => { if (current) setError(e.message) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [])
  async function send() {
    if (inFlight.current || !body || !consent || uncertain) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      const { data } = await api.post<{ data: ConversationMessage }>('/api/conversations/' + id + '/messages', { start_template: { confirmed_body: body, opt_in: true } })
      sent(data)
    } catch (e) { setError((e as Error).message); setConsent(false); if (e instanceof ApiError && e.code === 'send_unrecorded') setUncertain(true) }
    finally { setBusy(false); inFlight.current = false }
  }
  return <Popup title="Enviar plantilla de WhatsApp" close={() => { if (!busy) close() }}>
    {loading ? <p role="status">Cargando plantilla…</p> : body ? <>
      <p className="rounded-xl bg-slate-50 p-3 text-sm whitespace-pre-wrap">{body}</p>
      <label className="my-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} disabled={busy} /> Confirmo que el destinatario autorizó recibir mensajes de ONANO por WhatsApp.</label>
      <button type="button" className="btn-primary min-h-11 w-full" disabled={busy || !consent || uncertain} onClick={() => void send()}>Enviar plantilla</button>
    </> : <p className="text-sm text-slate-600">No hay una plantilla de inicio configurada. Contacta a un administrador para habilitar una plantilla aprobada en Twilio.</p>}
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
  </Popup>
}

export function ForwardDialog({ message, close, agentId, elevated }: { message: ConversationMessage; close: () => void; agentId: string; elevated: boolean }) {
  const [items, setItems] = useState<Conversation[]>([])
  const [q, setQ] = useState('')
  const [destination, setDestination] = useState('')
  const [part, setPart] = useState(message.media_urls?.length ? '0' : 'text')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      api.get<{ data: Conversation[] }>('/api/conversations/forward-recipients?q=' + encodeURIComponent(q.trim())).then(({ data }) => {
        if (current) setItems(data.filter(c => c.id !== message.conversation_id && c.status !== 'closed' && c.assigned_agent_id && (elevated || c.assigned_agent_id === agentId)))
      }).catch((e: Error) => { if (current) { setItems([]); setError(e.message) } }).finally(() => { if (current) setLoading(false) })
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [message.conversation_id, agentId, elevated, q])
  const recipient = items.find(c => c.id === destination)
  async function send() {
    if (!recipient || inFlight.current || done || uncertain) return
    inFlight.current = true; setError(''); setBusy(true)
    try {
      await api.post('/api/messages/' + message.id + '/forward', { destination_id: recipient.id, ...(part !== 'text' && { media_index: Number(part) }) })
      setDone(true)
    } catch (e) { setError((e as Error).message); if (e instanceof ApiError && e.code === 'send_unrecorded') setUncertain(true) }
    finally { setBusy(false); inFlight.current = false }
  }
  return <Popup title="Reenviar mensaje" close={() => { if (!busy) close() }}>
    {done ? <p role="status" className="text-green-700">Mensaje reenviado.</p> : <>
      <p className="mb-3 text-sm text-slate-500">Elige una conversación que puedas atender. La ventana de WhatsApp debe estar abierta.</p>
      <label className="block text-sm">Contenido<select className="input mt-1 w-full" value={part} onChange={e => setPart(e.target.value)} disabled={busy}>
        {message.body?.trim() && message.body !== 'Archivo multimedia' && <option value="text">Texto</option>}
        {message.media_urls?.map((_, i) => <option key={i} value={String(i)}>Adjunto {i + 1}</option>)}
      </select></label>
      {part === 'text' && <p className="my-2 line-clamp-4 rounded-xl bg-slate-50 p-3 text-sm">{message.body}</p>}
      <label className="my-3 block text-sm">Buscar destinatario<input className="input mt-1 w-full" type="search" value={q} onChange={e => { setQ(e.target.value); setDestination(''); setItems([]); setLoading(true); setError('') }} disabled={busy} /></label>
      {loading && <p role="status">Cargando conversaciones…</p>}
      <div className="max-h-48 space-y-1 overflow-y-auto">
        {items.map(c =>
          <label key={c.id} className="flex gap-2 rounded-xl border p-3 text-sm"><input type="radio" name="forwardDestination" checked={destination === c.id} onChange={() => setDestination(c.id)} disabled={busy} />
            <span>{c.contact?.name || c.contact?.whatsapp_number}<span className="block text-xs text-slate-500">{c.contact?.whatsapp_number}</span></span>
          </label>)}
      </div>
      {recipient && <p className="my-3 text-sm">¿Confirmas el envío a {recipient.contact?.name || recipient.contact?.whatsapp_number}?</p>}
      <button type="button" className="btn-primary min-h-11 w-full" disabled={!recipient || busy || uncertain} onClick={() => void send()}>Confirmar y reenviar</button>
    </>}
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
  </Popup>
}
