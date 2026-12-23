import { useEffect, useRef } from 'react'

/**
 * Refresco en vivo: vuelve a pedir los datos cada N segundos.
 *
 * Por qué polling y no una suscripción: el navegador del CRM no tiene
 * credencial de datos —la sesión es una cookie opaca— y `anon`/`authenticated`
 * no tienen ningún privilegio sobre `public.messages` ni `public.conversations`.
 * Una suscripción de Supabase Realtime desde el SPA no entregaría nada. El
 * refresco pasa por la API, que además vuelve a comprobar sesión y permisos
 * en cada llamada: es la puerta, no una comodidad.
 *
 * El ritmo lo pone la pantalla (un chat abierto exige más que una lista), y
 * el refresco se detiene solo cuando la pestaña no está a la vista: nadie
 * está mirando, y la petición sería gastada.
 */
export interface LiveRefreshOptions {
  /** Cada cuánto se refresca, en milisegundos. */
  intervalMs?: number
  /** Cuánto se espera tras un fallo: una API caída no se martillea. */
  errorIntervalMs?: number
  /** Con `false` no se refresca (la pantalla todavía no está lista). */
  enabled?: boolean
}

export function useLiveRefresh(
  refresh: () => Promise<unknown>,
  options: LiveRefreshOptions = {},
): void {
  const { intervalMs = 4000, errorIntervalMs = 15000, enabled = true } = options

  // El callback vive en una ref para que el efecto no se reinicie en cada
  // render: si se reiniciara, cada cambio de estado cancelaría el temporizador
  // y el chat dejaría de actualizarse justo cuando cambia algo.
  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  })

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let running = false
    let timer: ReturnType<typeof setTimeout> | undefined

    async function tick() {
      if (cancelled || running) return
      if (document.hidden) {
        // La pestaña no está a la vista: la vuelta a la vista dispara el
        // refresco, así que aquí solo se espera.
        timer = setTimeout(tick, intervalMs)
        return
      }
      let wait = intervalMs
      running = true
      try {
        await refreshRef.current()
      } catch {
        // Un fallo no corta el refresco: solo se aleja, porque lo que se está
        // mirando sigue siendo verdad y va a volver.
        wait = errorIntervalMs
      } finally {
        running = false
      }
      if (cancelled) return
      timer = setTimeout(tick, wait)
    }

    function onVisibility() {
      if (document.hidden || running) return
      // Volvió a la vista: lo que pasó mientras tanto no se sabe, así que se
      // pide de una vez y no se espera al próximo turno.
      if (timer) clearTimeout(timer)
      void tick()
    }

    document.addEventListener('visibilitychange', onVisibility)
    timer = setTimeout(tick, intervalMs)

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, intervalMs, errorIntervalMs])
}
