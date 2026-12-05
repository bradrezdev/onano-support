import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

const source = readFileSync(resolve(process.cwd(), 'public/sw-push.js'), 'utf8')
type Handler = (event: Record<string, unknown>) => void
const origin = 'https://crm.example.test'
const path = '/inbox/82222222-2222-4222-8222-222222222222'

function setup() {
  const handlers = new Map<string, Handler>()
  const show = vi.fn().mockResolvedValue(undefined)
  const openWindow = vi.fn().mockResolvedValue(undefined)
  const matchAll = vi.fn().mockResolvedValue([])
  const scope = {
    addEventListener: (event: string, handler: Handler) => handlers.set(event, handler),
    location: { origin },
    registration: { showNotification: show },
    clients: { openWindow, matchAll },
  }
  runInNewContext(source, { self: scope, URL })
  async function fire(name: string, event: Record<string, unknown>) {
    let done: Promise<unknown> | undefined
    handlers.get(name)?.({ ...event, waitUntil: (pending: Promise<unknown>) => { done = pending } })
    await done
  }
  return { fire, show, openWindow, matchAll, handlers }
}

describe('service worker de notificaciones', () => {
  it('muestra un aviso visible sin datos de cliente ni caché de respuestas privadas', async () => {
    const { fire, show, handlers } = setup()
    await fire('push', { data: { json: () => ({ title: 'Nombre privado', body: 'Texto privado', url: path }) } })
    expect(show).toHaveBeenCalledWith('ONANO Soporte', expect.objectContaining({ body: 'Tienes un mensaje nuevo.', data: { url: path } }))
    expect(handlers.has('fetch')).toBe(false)
  })

  it('también muestra una notificación visible si el payload no se puede leer', async () => {
    const { fire, show } = setup()
    await fire('push', { data: { json: () => { throw new Error('invalid JSON') } } })
    expect(show).toHaveBeenCalledWith('ONANO Soporte', expect.objectContaining({ data: { url: '/inbox' } }))
  })

  it('enfoca el chat correcto y nunca abre un destino externo', async () => {
    const { fire, openWindow, matchAll } = setup()
    const focus = vi.fn().mockResolvedValue(undefined)
    const close = vi.fn()
    matchAll.mockResolvedValueOnce([{ url: origin + path, focus }])
    await fire('notificationclick', { notification: { data: { url: path }, close } })
    expect(focus).toHaveBeenCalledOnce()
    expect(openWindow).not.toHaveBeenCalled()
    await fire('notificationclick', { notification: { data: { url: 'https://other.example.test' }, close } })
    expect(openWindow).toHaveBeenCalledWith(origin + '/inbox')
    expect(close).toHaveBeenCalledTimes(2)
  })
})
