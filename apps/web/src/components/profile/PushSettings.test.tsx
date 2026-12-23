import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '@/lib/api'
import { PushSettings } from './PushSettings'

const mocks = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), registration: vi.fn(),
  registerDevice: vi.fn(), disable: vi.fn(), needsHomeScreen: vi.fn(), toast: vi.fn(), owner: vi.fn(),
}))
vi.mock('@/lib/api', async (load) => ({
  ApiError: (await load<typeof import('@/lib/api')>()).ApiError,
  api: { get: mocks.get, post: mocks.post },
}))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => mocks.toast }))
vi.mock('@/lib/webPush', () => ({
  supportsWebPush: () => true,
  needsHomeScreen: mocks.needsHomeScreen,
  getPushRegistration: mocks.registration,
  decodeVapidKey: () => new Uint8Array([1]).buffer,
  localPushOwner: mocks.owner,
  registerDevice: mocks.registerDevice,
  disablePushOnCurrentBrowser: mocks.disable,
}))

const sub = { endpoint: 'https://push.example.test/123', unsubscribe: vi.fn() }
const subscribe = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('Notification', { permission: 'granted' })
  mocks.needsHomeScreen.mockReturnValue(false)
  mocks.owner.mockReturnValue(null)
  mocks.get.mockResolvedValue({ data: { publicKey: 'test-key' } })
  mocks.post.mockResolvedValue({ data: { ok: true } })
  mocks.registerDevice.mockResolvedValue(undefined)
  mocks.disable.mockResolvedValue(undefined)
  subscribe.mockResolvedValue(sub)
  mocks.registration.mockResolvedValue({ pushManager: { getSubscription: async () => null, subscribe } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Notificaciones del perfil', () => {
  it('no pide permisos hasta pulsar el botón, y permite probar y desactivar', async () => {
    render(<PushSettings userId="staff" />)
    const activate = await screen.findByRole('switch', { name: 'Notificaciones de mensajes' })
    await waitFor(() => expect((activate as HTMLButtonElement).disabled).toBe(false))
    expect(subscribe).not.toHaveBeenCalled()
    fireEvent.click(activate)
    await waitFor(() => expect(mocks.registerDevice).toHaveBeenCalledWith(sub, 'staff'))
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }))
    await waitFor(() => expect(activate.getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(await screen.findByRole('button', { name: 'Probar notificación' }))
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/api/push/test', { endpoint: sub.endpoint }))
    await waitFor(() => expect((activate as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(activate)
    await waitFor(() => expect(mocks.disable).toHaveBeenCalled())
    await waitFor(() => expect(activate.getAttribute('aria-checked')).toBe('false'))
  })

  it('no marca activo un endpoint local hasta que el servidor lo reconcilia', async () => {
    mocks.owner.mockReturnValue('staff')
    mocks.registration.mockResolvedValue({ pushManager: { getSubscription: async () => sub, subscribe } })
    mocks.registerDevice.mockRejectedValueOnce(new Error('offline'))
    render(<PushSettings userId="staff" />)
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo sincronizar')
    expect(screen.queryByText('Activas')).toBeNull()
    expect(subscribe).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('switch', { name: 'Notificaciones de mensajes' }))
    expect(await screen.findByText('Activas')).toBeTruthy()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('no vuelve a registrar una suscripción de otra cuenta', async () => {
    mocks.owner.mockReturnValue('another-user')
    mocks.registration.mockResolvedValue({ pushManager: { getSubscription: async () => sub, subscribe } })
    render(<PushSettings userId="staff" />)
    await screen.findByRole('button', { name: 'Eliminar registro anterior' })
    expect(mocks.registerDevice).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: 'Probar notificación' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('permite activar una suscripción nueva tras un 410 del proveedor', async () => {
    mocks.owner.mockReturnValue('staff')
    mocks.registration.mockResolvedValue({ pushManager: { getSubscription: async () => sub, subscribe } })
    mocks.post.mockRejectedValueOnce(new ApiError(410, 'push_expired', 'expired'))
    render(<PushSettings userId="staff" />)
    const toggle = await screen.findByRole('switch', { name: 'Notificaciones de mensajes' })
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(screen.getByRole('button', { name: 'Probar notificación' }))
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(mocks.disable).toHaveBeenCalledWith('staff', true)
    expect(screen.queryByText('Activas')).toBeNull()
    expect((await screen.findByRole('alert')).textContent).toContain('La suscripción venció')
  })

  it('en iPhone o iPad sin instalar muestra las instrucciones sin iniciar la suscripción', () => {
    mocks.needsHomeScreen.mockReturnValue(true)
    render(<PushSettings userId="staff" />)
    expect(screen.getByText(/Agregar a pantalla de inicio/)).toBeTruthy()
    expect(mocks.get).not.toHaveBeenCalled()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('si el permiso está denegado explica cómo reactivarlo en vez de insistir', async () => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    render(<PushSettings userId="staff" />)
    expect(screen.getByText(/El navegador bloqueó los avisos/)).toBeTruthy()
    const activate = await screen.findByRole('switch', { name: 'Notificaciones de mensajes' })
    expect((activate as HTMLButtonElement).disabled).toBe(true)
    expect(subscribe).not.toHaveBeenCalled()
  })
})
