/**
 * El guard de origen.
 *
 * La sesión del CRM es una cookie propia. Si una mutación llegara desde otro
 * sitio, el navegador mandaría la cookie y la escritura ocurriría con la
 * sesión de quien la pidió: por eso toda mutación exige el origen EXACTO de
 * la SPA.
 *
 * Este control vivía en `apps/api/src/middleware.ts`, que emitía una Edge
 * Function. Dentro de un servicio de Vercel eso se RECHAZA al desplegar
 * ("Middleware is not supported inside a service"), y renombrarlo a
 * `proxy.ts` tampoco lo arregla: dentro de un service el proxy nunca se
 * ejecuta (vercel/vercel#16915). Un guard de origen que no se ejecuta es
 * peor que no tener guard, así que el guard vive en la capa de autenticación,
 * que es la puerta que ya cruzan todas las rutas.
 *
 * El módulo es PURO: decide, no lee el entorno. El origen esperado lo
 * inyecta quien lo llama, y así se prueba sin ni un servidor.
 */

/** Los métodos que no cambian estado: nunca necesitan un Origin. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Los webhooks de Twilio están exentos: el que los protege es la FIRMA
 * (Twilio no manda Origin), y esa validación nunca se omite — sin firma, 403.
 */
const EXEMPT_PATHS = ['/api/webhooks/twilio']

/** Lo que el guard necesita saber de la petición. */
export interface OriginProbe {
  method: string
  pathname: string
  origin: string | null
}

/** ¿El método cambia estado? */
export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase())
}

/** ¿La ruta está exenta del guard de origen? */
export function isOriginExempt(pathname: string): boolean {
  return EXEMPT_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

/** Lee de la petición lo que el guard necesita. */
export function probeOrigin(request: Request): OriginProbe {
  return {
    method: request.method,
    pathname: new URL(request.url).pathname,
    origin: request.headers.get('origin'),
  }
}

/**
 * ¿Esta petición necesita un origen de confianza?
 *
 * Es la pregunta que se hace ANTES de leer el entorno: una lectura no
 * necesita origen, así que un entorno incompleto no puede romperla.
 */
export function needsOrigin(probe: OriginProbe): boolean {
  return !isSafeMethod(probe.method) && !isOriginExempt(probe.pathname)
}

/**
 * ¿La mutación viene de un origen que no es el de la SPA?
 *
 * Un Origin ausente también se rechaza: el navegador siempre lo manda en una
 * mutación, así que su ausencia significa que la petición no viene de la
 * SPA (y esa es la misma semántica que tenía el middleware).
 */
export function originRejected(probe: OriginProbe, expected: string): boolean {
  if (!needsOrigin(probe)) return false
  return probe.origin !== expected
}
