import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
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
            if (active) setError('No se pudo sincronizar la suscripción de este dispositivo. Pulsa Activar notificaciones para reintentar.')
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
          setError('La suscripción venció. Pulsa Activar notificaciones para volver a registrarla.')
        } catch {
          setDevice({ ...device, registered: false })
          setError('La suscripción venció. Desactiva las notificaciones y vuelve a activarlas.')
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
  const showActive = device?.registered && permission === 'granted' && !needsRenewal
  return (
    <section aria-labelledby="push-settings-title" className="card space-y-3 p-5">
      <h2 id="push-settings-title" className="flex items-center gap-2 font-semibold text-slate-900"><Bell size={18} aria-hidden="true" /> Notificaciones</h2>
      <p className="text-sm text-slate-600">Recibe avisos de mensajes nuevos en este dispositivo, aun cuando no tengas el CRM abierto.</p>
      {homeScreenRequired ? (
        <p className="rounded-lg bg-slate-100 p-3 text-sm">En iPhone o iPad, usa <strong>Compartir → Agregar a pantalla de inicio</strong>, abre ONANO Soporte desde su icono y activa los avisos en esta sección.</p>
      ) : !supported ? (
        <p className="text-sm text-slate-600">Este navegador o modo de navegación no admite notificaciones.</p>
      ) : unavailable ? (
        <p className="text-sm text-slate-600">El envío de avisos aún no está habilitado en el CRM.</p>
      ) : <>
        {!device && !error && <p role="status" className="text-sm text-slate-600">Comprobando disponibilidad…</p>}
        {permission === 'denied' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">El navegador bloqueó los avisos. En iPhone o iPad, revisa Ajustes → Notificaciones → ONANO Soporte. En otros equipos, revisa los permisos de este sitio.</p>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {!device && error && <button type="button" className="btn-ghost min-h-11" onClick={() => { setError(null); setReload((n) => n + 1) }}>Reintentar</button>}
        {belongsToOtherAccount && <p className="text-sm text-slate-600">Este dispositivo tiene un registro anterior. Desactívalo antes de activar avisos para tu cuenta.</p>}
        {needsRenewal && <p className="text-sm text-slate-600">El registro de este dispositivo cambió. Desactiva los avisos y actívalos de nuevo para actualizarlo.</p>}
        {device && <div className="flex flex-wrap items-center gap-2">
          {showActive && <span className="mr-auto text-sm font-medium text-emerald-700">Activas</span>}
          {!device.registered && !belongsToOtherAccount && !needsRenewal && <button type="button" className="btn-primary min-h-11" disabled={busy || permission === 'denied'} onClick={() => void enable()}>Activar notificaciones</button>}
          {showActive && <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => void sendTest()}>Enviar prueba</button>}
          {device.subscription && <button type="button" className="btn-ghost min-h-11" disabled={busy} onClick={() => void disable()}>Desactivar notificaciones</button>}
        </div>}
      </>}
    </section>
  )
}

export default PushSettings
