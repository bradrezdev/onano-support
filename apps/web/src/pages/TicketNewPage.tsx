import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Plus, Search } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { api, ApiError } from '@/lib/api'
import { canWith } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'

interface Category {
  id: string
  name: string
  children: Category[]
}

interface Contact {
  id: string
  whatsapp_number: string
  name: string
  email: string | null
}

interface Agent {
  id: string
  display_name: string | null
  role_key: string
}

interface Project {
  id: string
  name: string
  flows: { id: string; name: string }[]
}

const emptyContact = { whatsapp_number: '', name: '', email: '' }
const fieldClass = 'input mt-1 min-h-11 rounded-xl text-base sm:text-sm'
const labelClass = 'text-sm font-medium text-slate-800'

function descriptionDoc(value: string) {
  return {
    type: 'doc',
    content: value.trim().split(/\r?\n/).map((line) => ({
      type: 'paragraph',
      ...(line ? { content: [{ type: 'text', text: line }] } : {}),
    })),
  }
}

function contactProblem(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'duplicate') return 'Ya existe un cliente con ese WhatsApp. Búscalo por número y selecciónalo.'
    if (error.code === 'invalid_phone') return 'Escribe un número de WhatsApp válido con código de país.'
    if (error.status === 403) return 'No tienes permiso para crear clientes.'
  }
  return 'No se pudo crear el cliente. Revisa los datos e inténtalo de nuevo.'
}

export default function TicketNewPage() {
  const toast = useToast()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const presetContactId = searchParams.get('contact_id')
  const profile = useAuthStore((state) => state.profile)
  const canAssign = canWith(profile, 'ticket.assign')
  const canBrowseProjects = canWith(profile, 'conversation.read')
  const canCreateContact = profile?.permissions?.some((key: string) => key === 'contact.create') ?? false

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [contact, setContact] = useState<Contact | null>(null)
  const [contactSearch, setContactSearch] = useState('')
  const [contactResults, setContactResults] = useState<{ query: string; rows: Contact[] | null } | null>(null)
  const [presetStatus, setPresetStatus] = useState<{ id: string; failed: boolean } | null>(null)
  const [categories, setCategories] = useState<Category[] | null>(null)
  const [categoryFailed, setCategoryFailed] = useState(false)
  const [categoryId, setCategoryId] = useState('')
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [optionalFailed, setOptionalFailed] = useState(false)
  const [assignedTo, setAssignedTo] = useState('')
  const [projectId, setProjectId] = useState('')
  const [flowId, setFlowId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showNewContact, setShowNewContact] = useState(false)
  const [newContact, setNewContact] = useState(emptyContact)
  const [creatingContact, setCreatingContact] = useState(false)
  const [contactError, setContactError] = useState<string | null>(null)
  const saving = useRef(false)
  const titleInput = useRef<HTMLInputElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const categoryInput = useRef<HTMLSelectElement>(null)
  const descriptionInput = useRef<HTMLTextAreaElement>(null)

  const term = contactSearch.trim()
  const results = contactResults?.query === term ? contactResults : null
  const presetLoading = Boolean(presetContactId && presetStatus?.id !== presetContactId)
  const presetFailed = Boolean(presetContactId && presetStatus?.id === presetContactId && presetStatus.failed)
  const selectedProject = projects?.find((p) => p.id === projectId) ?? null
  const formBusy = submitting || creatingContact
  const optionalFields = canAssign || canBrowseProjects

  useEffect(() => {
    if (!presetContactId) return
    let cancelled = false
    void api.get<{ data: Contact }>(`/api/contacts/${encodeURIComponent(presetContactId)}`)
      .then(({ data }) => {
        if (cancelled) return
        if (data?.id === presetContactId) {
          setContact(data)
          setPresetStatus({ id: presetContactId, failed: false })
        } else {
          setPresetStatus({ id: presetContactId, failed: true })
        }
      })
      .catch(() => { if (!cancelled) setPresetStatus({ id: presetContactId, failed: true }) })
    return () => { cancelled = true }
  }, [presetContactId])

  useEffect(() => {
    if (contact || presetLoading || showNewContact) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ limit: '12' })
      if (term) params.set('q', term)
      void api.get<{ data: Contact[] }>(`/api/contacts?${params}`)
        .then(({ data }) => { if (!cancelled) setContactResults({ query: term, rows: data }) })
        .catch(() => { if (!cancelled) setContactResults({ query: term, rows: null }) })
    }, term ? 220 : 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [contact, presetLoading, showNewContact, term])

  useEffect(() => {
    let cancelled = false
    void api.get<{ data: Category[] }>('/api/categories')
      .then(({ data }) => { if (!cancelled) setCategories(data) })
      .catch(() => { if (!cancelled) setCategoryFailed(true) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (canAssign) {
      void api.get<{ data: Agent[] }>('/api/users/assignable')
        .then(({ data }) => { if (!cancelled) setAgents(data) })
        .catch(() => { if (!cancelled) setOptionalFailed(true) })
    }
    if (canBrowseProjects) {
      void api.get<{ data: Project[] }>('/api/themes')
        .then(({ data }) => { if (!cancelled) setProjects(data) })
        .catch(() => { if (!cancelled) setOptionalFailed(true) })
    }
    return () => { cancelled = true }
  }, [canAssign, canBrowseProjects])

  function selectContact(value: Contact) {
    setContact(value)
    setContactSearch('')
    setShowNewContact(false)
    setContactError(null)
    setError(null)
  }

  function openNewContact() {
    const isPhone = /^[+\d()\s.-]+$/.test(term) && term.replace(/\D/g, '').length >= 8
    setNewContact(isPhone ? { ...emptyContact, whatsapp_number: term } : emptyContact)
    setContactError(null)
    setShowNewContact(true)
  }

  async function createContact() {
    if (!canCreateContact || saving.current) return
    const phone = newContact.whatsapp_number.trim()
    const email = newContact.email.trim()
    if (!newContact.name.trim() || phone.length < 8 || phone.length > 20) {
      setContactError('Escribe el nombre y un número válido con código de país.')
      return
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setContactError('Escribe un correo válido o deja ese campo vacío.')
      return
    }
    const digits = phone.replace(/\D/g, '')
    const existing = results?.rows?.find((entry) => entry.whatsapp_number.replace(/\D/g, '') === digits)
    if (existing) {
      setContactError('Ya existe un cliente con ese WhatsApp. Cancela el registro y selecciónalo en la lista.')
      return
    }

    saving.current = true
    setCreatingContact(true)
    setContactError(null)
    try {
      const { data } = await api.post<{ data: Contact }>('/api/contacts', {
        whatsapp_number: phone,
        name: newContact.name.trim(),
        email: email || undefined,
      })
      selectContact(data)
      setNewContact(emptyContact)
    } catch (err) {
      setContactError(contactProblem(err))
    } finally {
      saving.current = false
      setCreatingContact(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving.current || presetLoading) return
    const missing = !name.trim() ? ['Escribe un título para la incidencia.', titleInput.current] as const
      : !contact ? ['Selecciona el cliente de esta incidencia.', searchInput.current] as const
      : !categoryId ? ['Selecciona una categoría.', categoryInput.current] as const
      : !description.trim() ? ['Describe qué pasó y qué necesita el cliente.', descriptionInput.current] as const
      : null
    if (missing) {
      setError(missing[0])
      missing[1]?.focus()
      return
    }
    if (!contact) return

    saving.current = true
    setSubmitting(true)
    setError(null)
    try {
      const { data } = await api.post<{ data: { id: string } }>('/api/tickets', {
        contact_id: contact.id,
        category_id: categoryId,
        name: name.trim(),
        description: descriptionDoc(description),
        assigned_to: canAssign ? assignedTo || null : null,
        theme_id: canBrowseProjects ? projectId || null : null,
        flow_id: canBrowseProjects ? flowId || null : null,
      })
      toast('Incidencia creada.', 'success')
      navigate(`/incidencias/${data.id}`)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_fk') {
        setError('El cliente o la categoría ya no están disponibles. Revisa la selección e inténtalo de nuevo.')
      } else if (err instanceof ApiError && err.status === 403) {
        setError('No tienes permiso para crear incidencias.')
      } else {
        setError('No se pudo crear la incidencia. Tus datos siguen aquí; intenta guardarla de nuevo.')
      }
    } finally {
      saving.current = false
      setSubmitting(false)
    }
  }

  const cancelTo = presetContactId && !presetFailed
    ? `/contacts/${encodeURIComponent(presetContactId)}`
    : '/incidencias'

  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 sm:space-y-4">
      <header className="rounded-2xl bg-white px-4 py-4 ring-1 ring-slate-200/80 sm:px-6">
        <Link to={cancelTo} className="inline-flex min-h-11 items-center gap-2 rounded-lg pr-2 text-sm font-medium text-slate-600 hover:text-slate-900 focus-visible:ring-2 focus-visible:ring-brand-500">
          <ArrowLeft size={16} aria-hidden="true" />
          {presetContactId && !presetFailed ? 'Volver al cliente' : 'Volver a incidencias'}
        </Link>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">Nueva incidencia</h1>
        <p className="mt-1 text-sm text-slate-600">Registra lo ocurrido y lo que el cliente necesita resolver.</p>
      </header>

      <form onSubmit={submit} noValidate className="space-y-3 sm:space-y-4">
        <fieldset disabled={formBusy} className="min-w-0 space-y-4 rounded-2xl bg-white p-4 ring-1 ring-slate-200/80 sm:p-6">
          <legend className="sr-only">Datos de la incidencia</legend>
          <div>
            <label htmlFor="incident-title" className={labelClass}>Título</label>
            <input id="incident-title" ref={titleInput} type="text" required maxLength={200} className={fieldClass} value={name}
              onChange={(event) => setName(event.target.value)} placeholder="Ej. Pedido entregado incompleto" />
          </div>

          <div className="space-y-2">
            <h2 className={labelClass}>Cliente</h2>
            {presetLoading ? (
              <p className="text-sm text-slate-500" role="status">Cargando cliente…</p>
            ) : contact ? (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-1.5 ring-1 ring-slate-200/80">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-slate-900">{contact.name}</p>
                  <p className="break-words text-xs text-slate-600">{contact.whatsapp_number}</p>
                </div>
                <button type="button" className="btn-ghost min-h-11 shrink-0" onClick={() => setContact(null)}>Cambiar</button>
              </div>
            ) : showNewContact ? (
              <div className="min-w-0 space-y-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200/80">
                <h3 className={labelClass}>Nuevo cliente</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className={labelClass}>Nombre completo
                    <input type="text" autoComplete="off" maxLength={200} className={fieldClass} value={newContact.name}
                      onChange={(event) => setNewContact({ ...newContact, name: event.target.value })} />
                  </label>
                  <label className={labelClass}>WhatsApp
                    <input type="tel" autoComplete="off" placeholder="+52…" maxLength={20} className={fieldClass} value={newContact.whatsapp_number}
                      onChange={(event) => setNewContact({ ...newContact, whatsapp_number: event.target.value })} />
                  </label>
                </div>
                <label className={`block ${labelClass}`}>Correo electrónico <span className="font-normal text-slate-500">(opcional)</span>
                  <input type="email" autoComplete="off" className={fieldClass} value={newContact.email}
                    onChange={(event) => setNewContact({ ...newContact, email: event.target.value })} />
                </label>
                {contactError && <p className="text-sm text-red-700" role="alert">{contactError}</p>}
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className="btn-ghost min-h-11" onClick={() => { setShowNewContact(false); setContactError(null) }}>Volver a la búsqueda</button>
                  <button type="button" className="btn-primary min-h-11" onClick={() => void createContact()}>{creatingContact ? 'Guardando…' : 'Guardar y seleccionar'}</button>
                </div>
              </div>
            ) : (
              <>
                {presetFailed && <p className="text-sm text-slate-600">No se pudo recuperar el cliente del enlace. Búscalo aquí.</p>}
                <div className="relative">
                  <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input ref={searchInput} type="search" aria-label="Buscar cliente" autoComplete="off" className={`${fieldClass} pl-9`}
                    value={contactSearch} onChange={(event) => setContactSearch(event.target.value)} placeholder="Nombre, WhatsApp o correo" />
                </div>
                {!results ? <p role="status" className="text-sm text-slate-500">{term ? 'Buscando…' : 'Cargando clientes…'}</p>
                  : results.rows === null ? <p role="status" className="text-sm text-amber-800">No se pudo consultar la lista. Ajusta la búsqueda e inténtalo de nuevo.</p>
                  : results.rows.length === 0 ? <p role="status" className="text-sm text-slate-600">{term ? 'No encontramos clientes con esa búsqueda.' : 'Aún no hay clientes registrados.'}</p>
                  : (
                    <ul aria-label={term ? 'Resultados de clientes' : 'Clientes recientes'} className="max-h-36 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                      {results.rows.map((entry) => (
                        <li key={entry.id}>
                          <button type="button" className="flex min-h-11 w-full flex-col justify-center gap-0.5 px-3 py-1.5 text-left hover:bg-slate-50 focus-visible:bg-slate-50"
                            onClick={() => selectContact(entry)}>
                            <span className="break-words text-sm font-medium text-slate-900">{entry.name}</span>
                            <span className="break-words text-xs text-slate-600">{entry.whatsapp_number}{entry.email ? ` · ${entry.email}` : ''}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                {canCreateContact && (
                  <button type="button" className="btn-ghost min-h-11 px-2" onClick={openNewContact}>
                    <Plus size={16} aria-hidden="true" /> Crear cliente
                  </button>
                )}
              </>
            )}
          </div>

          <div>
            <label htmlFor="incident-category" className={labelClass}>Categoría</label>
            <select id="incident-category" ref={categoryInput} required value={categoryId} className={fieldClass} disabled={!categories?.length}
              onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">{categories?.length ? 'Selecciona una categoría' : categoryFailed || categories ? 'Sin categorías disponibles' : 'Cargando categorías…'}</option>
              {categories?.map((entry) => (
                <optgroup key={entry.id} label={entry.name}>
                  <option value={entry.id}>{entry.name}</option>
                  {entry.children.map((child) => <option key={child.id} value={child.id}>{entry.name} › {child.name}</option>)}
                </optgroup>
              ))}
            </select>
            {categoryFailed ? <p role="status" className="mt-1 text-sm text-red-700">No se pudieron cargar las categorías.</p>
              : categories?.length === 0 && <p className="mt-1 text-sm text-slate-600">Pide a Administración que cree una categoría para poder continuar.</p>}
          </div>

          <div>
            <label htmlFor="incident-description" className={labelClass}>Descripción</label>
            <p id="incident-description-help" className="mt-1 text-sm text-slate-600">Explica qué pasó y qué necesita el cliente. Incluye el número de pedido si aplica.</p>
            <textarea id="incident-description" ref={descriptionInput} aria-describedby="incident-description-help" required rows={4}
              className={`${fieldClass} resize-y`} value={description} onChange={(event) => setDescription(event.target.value)} />
          </div>
        </fieldset>

        {optionalFields && (
          <fieldset disabled={formBusy} className="min-w-0 space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200/80 sm:p-6">
            <legend className="sr-only">Seguimiento opcional</legend>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Seguimiento <span className="font-normal text-slate-500">(opcional)</span></h2>
              <p className="mt-1 text-sm text-slate-600">También puedes completarlo desde el detalle de la incidencia.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {canAssign && (
                <div>
                  <label htmlFor="new-assignee" className={labelClass}>Asignar a</label>
                  <select id="new-assignee" className={fieldClass} value={assignedTo} disabled={!agents?.length}
                    onChange={(event) => setAssignedTo(event.target.value)}>
                    <option value="">Sin asignar</option>
                    {agents?.map((agent) => <option key={agent.id} value={agent.id}>{agent.display_name?.trim() || agent.role_key}</option>)}
                  </select>
                </div>
              )}
              {canBrowseProjects && (
                <div>
                  <label htmlFor="new-project" className={labelClass}>Proyecto</label>
                  <select id="new-project" className={fieldClass} value={projectId} disabled={!projects?.length}
                    onChange={(event) => { setProjectId(event.target.value); setFlowId('') }}>
                    <option value="">Sin proyecto</option>
                    {projects?.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </div>
              )}
              {selectedProject && (
                <div>
                  <label htmlFor="new-flow" className={labelClass}>Fase</label>
                  <select id="new-flow" className={fieldClass} value={flowId} disabled={!selectedProject.flows.length}
                    onChange={(event) => setFlowId(event.target.value)}>
                    <option value="">Sin fase</option>
                    {selectedProject.flows.map((flow) => <option key={flow.id} value={flow.id}>{flow.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            {optionalFailed && <p role="status" className="text-sm text-amber-800">No se pudieron cargar todas las opciones. Puedes guardar la incidencia sin ellas.</p>}
          </fieldset>
        )}

        {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        <div className="flex flex-col-reverse items-stretch gap-2 sm:flex-row sm:justify-end">
          <Link to={cancelTo} className="btn-ghost min-h-11">Cancelar</Link>
          <button type="submit" className="btn-primary min-h-11 rounded-xl" disabled={formBusy || presetLoading || Boolean(categories && !categories.length) || categoryFailed}>
            {submitting ? 'Guardando…' : 'Crear incidencia'}
          </button>
        </div>
      </form>
    </div>
  )
}
