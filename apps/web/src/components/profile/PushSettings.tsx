import { useEffect, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import {
  decodeVapidKey,
  disablePushOnCurrentBrowser,
  getPushRegistration,
  localPushOwner,
  needsHomeScreen,
  registerDevice,
  supportsWebPush,
} from '@/lib/webPush'
import { useToast } from '@/components/ui/Toast'

interface Device {
  registration: ServiceWorkerRegistration
  applicationServerKey: ArrayBuffer
  subscription: PushSubscription | null
  registered: boolean
}

export function PushSettings({ userId }: { userId: string }) {
  const supported = supportsWebPush()
  const homeScreenRequired = needsHomeScreen()
  const [device, setDevice] = useState<Device | null>(null)
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [cleanupRequired, setCleanupRequired] = useState(false)
  const [permission, setPermission] = useState<NotificationPermission>('default')
  const toast = useToast()

  useEffect(() => {
    if (!supported || homeScreenRequired) return
    let active = true
    const checkPermission = () => setPermission(Notification.permission)
    checkPermission()
    window.addEventListener('focus', checkPermission)
    void (async () => {
      try {
        const { data } = await api.get<{ data: { publicKey: string | null } }>('/api/push/config')
        if (!data.publicKey) {
          if (active) setUnavailable(true)
          return
        }
        const key = decodeVapidKey(data.publicKey)
        const registration = await getPushRegistration()
        const subscription = await registration.pushManager.getSubscription()
        if (!active) return
        const existingKey = subscription?.options?.applicationServerKey
        const currentKey = existingKey ? new Uint8Array(existingKey) : null
        const sameKey = !currentKey || (currentKey.length === key.byteLength &&
          new Uint8Array(key).every((byte, index) => byte === currentKey[index]))
        const optedIn = Boolean(subscription && localPushOwner() === userId && Notification.permission === 'granted' && sameKey)
        // The browser can remember the endpoint after its server registration
        // was lost. Reconcile only a device this account already enabled.
        let registered = false
        if (optedIn && subscription) {
          try {
            await registerDevice(subscription, userId)
            registered = true
          } catch {
            if (active) setError('No se pudo sincronizar la suscripción de este dispositivo. Vuelve a activar el interruptor para reintentar.')
          }
        }
        if (active) {
          setUnavailable(false)
          setDevice({ registration, applicationServerKey: key, subscription, registered })
        }
      } catch {
        if (active) setError('No se pudo comprobar el estado de las notificaciones.')
      }
    })()
    return () => {
      active = false
      window.removeEventListener('focus', checkPermission)
    }
  }, [homeScreenRequired, supported, userId, reload])

  async function enable() {
    if (!device || busy) return
    setBusy(true)
    setError(null)
    let created: PushSubscription | null = null
    try {
      // The subscription prompt must be initiated directly by this click.
      const pending = device.subscription
        ? Promise.resolve(device.subscription)
        : device.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: device.applicationServerKey })
      const sub = await pending
      if (!device.subscription) created = sub
      await registerDevice(sub, userId)
      setDevice({ ...device, subscription: sub, registered: true })
      toast('Notificaciones activadas en este dispositivo.', 'success')
    } catch (e) {
      if (created) await created.unsubscribe().catch(() => false)
      if (Notification.permission !== 'denied') {
        setError(e instanceof Error ? e.message : 'No se pudieron activar los avisos.')
      }
    } finally {
      setPermission(Notification.permission)
      setBusy(false)
    }
  }

  async function disable() {
    if (!device || busy) return
    setBusy(true)
    setError(null)
    try {
      await disablePushOnCurrentBrowser(undefined, belongsToOtherAccount)
      setDevice({ ...device, subscription: null, registered: false })
      setCleanupRequired(false)
      toast('Notificaciones desactivadas en este dispositivo.', 'success')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron desactivar los avisos.')
    } finally {
      setBusy(false)
    }
  }

  async function sendTest() {
    const endpoint = device?.registered ? device.subscription?.endpoint : null
    if (!device || !endpoint || busy || permission !== 'granted') return
    setBusy(true)
    setError(null)
    try {
      await api.post('/api/push/test', { endpoint })
      toast('Prueba enviada al servicio de notificaciones.', 'success')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'push_expired') {
        try {
          await disablePushOnCurrentBrowser(userId, true)
          setDevice({ ...device, subscription: null, registered: false })
          setError('La suscripción venció. Activa el interruptor para volver a registrarla.')
        } catch {
          setDevice({ ...device, registered: false })
          setCleanupRequired(true)
          setError('La suscripción venció. Elimina el registro anterior y activa el interruptor.')
        }
      } else {
        setError(e instanceof Error ? e.message : 'No se pudo enviar la prueba.')
      }
    } finally {
      setBusy(false)
    }
  }

  const belongsToOtherAccount = Boolean(device?.subscription && localPushOwner() && localPushOwner() !== userId)
  const subscriptionKey = device?.subscription?.options?.applicationServerKey
  const currentKey = subscriptionKey ? new Uint8Array(subscriptionKey) : null
  const needsRenewal = Boolean(device && currentKey &&
    (currentKey.length !== device.applicationServerKey.byteLength ||
      new Uint8Array(device.applicationServerKey).some((byte, index) => byte !== currentKey[index])))
  const showActive = Boolean(device?.registered && permission === 'granted' && !needsRenewal && !belongsToOtherAccount)
  const mustClean = Boolean(device?.subscription && (belongsToOtherAccount || needsRenewal || cleanupRequired || permission === 'denied'))
  const switchDisabled = !supported || homeScreenRequired || unavailable || !device || busy || permission === 'denied' || mustClean
  return (
    <section aria-labelledby="push-settings-title" className="space-y-3">
      <h2 id="push-settings-title" className="ios-settings-title">Notificaciones</h2>
      <div className="ios-settings-group">
        <div className="ios-settings-row">
          <div className="min-w-0 flex-1">
            <span id="push-toggle-label" className="block text-base font-medium text-slate-900">Notificaciones de mensajes</span>
            <span className="block text-xs text-slate-500">{!device && supported && !homeScreenRequired && !unavailable && !error ? 'Comprobando…' : showActive ? 'Activas' : 'Inactivas'}</span>
          </div>
          <button type="button" role="switch" aria-labelledby="push-toggle-label" aria-checked={showActive}
            aria-describedby="push-settings-description" aria-busy={busy || undefined} disabled={switchDisabled}
            className="ios-switch" onClick={() => { if (showActive) void disable(); else void enable() }}>
            <span aria-hidden="true" className="ios-switch-thumb" />
          </button>
        </div>
      </div>
      <p id="push-settings-description" className="ios-settings-description">Recibe avisos de mensajes nuevos en este dispositivo, aun cuando no tengas el CRM abierto.</p>
      {homeScreenRequired ? (
        <p className="ios-settings-description">En iPhone o iPad, usa <strong>Compartir → Agregar a pantalla de inicio</strong>, abre ONANO Soporte desde su icono y activa los avisos en esta sección.</p>
      ) : !supported ? (
        <p className="ios-settings-description">Este navegador o modo de navegación no admite notificaciones.</p>
      ) : unavailable ? (
        <p className="ios-settings-description">El envío de avisos aún no está habilitado en el CRM.</p>
      ) : <>
        {permission === 'denied' && <p className="ios-settings-description text-amber-900">El navegador bloqueó los avisos. En iPhone o iPad, revisa Ajustes → Notificaciones → ONANO Soporte. En otros equipos, revisa los permisos de este sitio.</p>}
        {error && <p role="alert" className="ios-settings-description text-red-800">{error}</p>}
        {!device && error && <button type="button" className="btn-ghost w-full min-h-11" onClick={() => { setError(null); setReload((n) => n + 1) }}>Reintentar</button>}
        {belongsToOtherAccount && <p className="ios-settings-description">Este dispositivo tiene un registro anterior. Elimínalo antes de activar avisos para tu cuenta.</p>}
        {needsRenewal && <p className="ios-settings-description">El registro de este dispositivo cambió. Elimínalo y vuelve a activar el interruptor.</p>}
        {mustClean && <button type="button" className="btn-ghost w-full min-h-11" disabled={busy} onClick={() => void disable()}>Eliminar registro anterior</button>}
      </>}
      <button type="button" className="btn-primary w-full min-h-12" disabled={busy || !showActive} onClick={() => void sendTest()}>Probar notificación</button>
    </section>
  )
}

export default PushSettings
