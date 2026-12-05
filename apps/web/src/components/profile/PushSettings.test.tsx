import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PushSettings } from './PushSettings'

const mocks = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), registration: vi.fn(),
  registerDevice: vi.fn(), disable: vi.fn(), needsHomeScreen: vi.fn(), toast: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { get: mocks.get, post: mocks.post } }))
vi.mock('@/components/ui/Toast', () => ({ useToast: () => mocks.toast }))
vi.mock('@/lib/webPush', () => ({
  supportsWebPush: () => true,
  needsHomeScreen: mocks.needsHomeScreen,
  getPushRegistration: mocks.registration,
  decodeVapidKey: () => new Uint8Array([1]).buffer,
  localPushOwner: () => null,
  registerDevice: mocks.registerDevice,
  disablePushOnCurrentBrowser: mocks.disable,
}))

const sub = { endpoint: 'https://push.example.test/123', unsubscribe: vi.fn() }
const subscribe = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('Notification', { permission: 'granted' })
  mocks.needsHomeScreen.mockReturnValue(false)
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
    const activate = await screen.findByRole('button', { name: 'Activar notificaciones' })
    expect(subscribe).not.toHaveBeenCalled()
    fireEvent.click(activate)
    await waitFor(() => expect(mocks.registerDevice).toHaveBeenCalledWith(sub, 'staff'))
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }))
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar prueba' }))
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/api/push/test', { endpoint: sub.endpoint }))
    fireEvent.click(await screen.findByRole('button', { name: 'Desactivar notificaciones' }))
    await waitFor(() => expect(mocks.disable).toHaveBeenCalled())
    await screen.findByRole('button', { name: 'Activar notificaciones' })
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
    const activate = await screen.findByRole('button', { name: 'Activar notificaciones' })
    expect((activate as HTMLButtonElement).disabled).toBe(true)
    expect(subscribe).not.toHaveBeenCalled()
  })
})
