import { describe, it, expect } from 'vitest'
import { isOriginExempt, isSafeMethod, originRejected, probeOrigin } from './origin-guard'

/**
 * El guard de origen.
 *
 * La sesión del CRM es una cookie propia: si una mutación llegara desde otro
 * sitio, el navegador mandaría la cookie y la escritura ocurriría con la
 * sesión de quien la pidió. Por eso toda mutación exige el origen EXACTO de
 * la SPA.
 *
 * Este módulo vive en la capa de autenticación (no en un middleware) porque
 * un servicio de Vercel no puede emitir middleware: la Edge Function se
 * rechaza al desplegar. Y no basta con moverlo: un guard que no se ejecuta
 * es peor que no tener guard.
 *
 * El módulo es PURO: decide, no lee el entorno. El origen esperado lo
 * inyecta quien lo llama.
 */

const ORIGIN = 'https://crm.example.test'

describe('origin-guard — métodos que no cambian estado', () => {
  it('GET, HEAD y OPTIONS no dependen del Origin', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(isSafeMethod(method)).toBe(true)
      expect(originRejected({ method, pathname: '/api/me', origin: null }, ORIGIN)).toBe(false)
      expect(
        originRejected(
          { method, pathname: '/api/me', origin: 'https://otro.example.test' },
          ORIGIN,
        ),
      ).toBe(false)
    }
  })

  it('una lectura con el Origin equivocado no se rechaza', () => {
    expect(
      originRejected(
        { method: 'GET', pathname: '/api/tickets', origin: 'https://otro.example.test' },
        ORIGIN,
      ),
    ).toBe(false)
  })
})

describe('origin-guard — mutaciones', () => {
  it('una mutación con un Origin ajeno se rechaza', () => {
    expect(
      originRejected(
        { method: 'PATCH', pathname: '/api/me', origin: 'https://otro.example.test' },
        ORIGIN,
      ),
    ).toBe(true)
  })

  it('una mutación sin Origin se rechaza (misma semántica que el middleware)', () => {
    expect(originRejected({ method: 'POST', pathname: '/api/tickets', origin: null }, ORIGIN)).toBe(
      true,
    )
  })

  it('una mutación con el Origin exacto se acepta', () => {
    expect(
      originRejected({ method: 'POST', pathname: '/api/tickets', origin: ORIGIN }, ORIGIN),
    ).toBe(false)
  })

  it('un Origin con una barra final no es el mismo origen', () => {
    expect(
      originRejected(
        { method: 'POST', pathname: '/api/tickets', origin: ORIGIN + '/' },
        ORIGIN,
      ),
    ).toBe(true)
  })
})

describe('origin-guard — los webhooks de Twilio', () => {
  it('el webhook de entrada y el de estado están exentos', () => {
    expect(isOriginExempt('/api/webhooks/twilio')).toBe(true)
    expect(isOriginExempt('/api/webhooks/twilio/status')).toBe(true)
    expect(
      originRejected(
        { method: 'POST', pathname: '/api/webhooks/twilio', origin: null },
        ORIGIN,
      ),
    ).toBe(false)
  })

  it('una ruta parecida NO está exenta', () => {
    expect(isOriginExempt('/api/webhooks/twilio-otro')).toBe(false)
    expect(isOriginExempt('/api/webhooks')).toBe(false)
    expect(isOriginExempt('/api/me')).toBe(false)
  })
})

describe('origin-guard — la sonda', () => {
  it('lee el método, la ruta y el Origin de la petición', () => {
    const request = new Request('https://crm.example.test/api/me?x=1', {
      method: 'PATCH',
      headers: { origin: 'https://otro.example.test' },
    })
    expect(probeOrigin(request)).toEqual({
      method: 'PATCH',
      pathname: '/api/me',
      origin: 'https://otro.example.test',
    })
  })

  it('una petición sin Origin devuelve null, no undefined', () => {
    const request = new Request('https://crm.example.test/api/me')
    expect(probeOrigin(request).origin).toBeNull()
  })
})
