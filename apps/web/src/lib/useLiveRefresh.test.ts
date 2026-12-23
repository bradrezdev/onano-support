import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useLiveRefresh } from './useLiveRefresh'

/**
 * El refresco en vivo es el sustituto de Realtime en este CRM: el navegador
 * no tiene credencial de datos, así que la conversación se actualiza
 * preguntando a la API. Estas pruebas fijan el ritmo, el backoff y las dos
 * reglas que importan: no se gasta una petición con la pestaña oculta, y un
 * fallo no deja de refrescar para siempre.
 */
describe('useLiveRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('refresca de nuevo cada intervalo', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000 }))

    expect(refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('un fallo aleja el siguiente intento en vez de cortar el refresco', async () => {
    const refresh = vi.fn().mockRejectedValue(new Error('offline'))
    renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000, errorIntervalMs: 5000 }))

    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).toHaveBeenCalledTimes(1)
    // Todavía no toca reintentar: el fallo aleja el reloj.
    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('con enabled=false no refresca', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000, enabled: false }))

    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('no gasta peticiones con la pestaña oculta', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000 }))

    await vi.advanceTimersByTimeAsync(3000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('al volver a la vista refresca de inmediato', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000 }))

    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).not.toHaveBeenCalled()

    hidden.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('no superpone un refresco lento al volver a la pestaña', async () => {
    let finish!: () => void
    const refresh = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000 }))
    await vi.advanceTimersByTimeAsync(1000)
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(4000)
    expect(refresh).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(1000)
    expect(refresh).toHaveBeenCalledTimes(2)
    finish()
  })

  it('al desmontar deja de refrescar', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const { unmount } = renderHook(() => useLiveRefresh(refresh, { intervalMs: 1000 }))

    unmount()
    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('el callback siempre es el último: un render no reinicia el reloj', async () => {
    const viejo = vi.fn().mockResolvedValue(undefined)
    const nuevo = vi.fn().mockResolvedValue(undefined)
    const { rerender } = renderHook(({ fn }) => useLiveRefresh(fn, { intervalMs: 1000 }), {
      initialProps: { fn: viejo },
    })

    rerender({ fn: nuevo })
    await vi.advanceTimersByTimeAsync(1000)
    expect(nuevo).toHaveBeenCalledTimes(1)
    expect(viejo).not.toHaveBeenCalled()
  })
})
