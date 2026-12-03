import { describe, it, expect } from 'vitest'
import {
  isOriginExempt,
  isSafeMethod,
  needsOrigin,
  originRejected,
  probeOrigin,
} from './origin-guard'

/**
 * El guard de origen (puro).
 *
 * El porqué de que viva en la capa de autenticación y no en un middleware
 * está en el módulo (`origin-guard.ts`). Aquí se fija la DECISIÓN: qué es
 * una mutación, qué rutas están exentas y qué se rechaza.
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

describe('origin-guard — qué necesita un origen de confianza', () => {
  it('una mutación necesita origen', () => {
    expect(needsOrigin({ method: 'PATCH', pathname: '/api/me', origin: null })).toBe(true)
    expect(needsOrigin({ method: 'POST', pathname: '/api/tickets', origin: null })).toBe(true)
    expect(needsOrigin({ method: 'DELETE', pathname: '/api/contacts/1', origin: null })).toBe(true)
  })

  it('una lectura NO necesita origen (un entorno incompleto no puede romperla)', () => {
    expect(needsOrigin({ method: 'GET', pathname: '/api/me', origin: null })).toBe(false)
    expect(needsOrigin({ method: 'HEAD', pathname: '/api/me', origin: null })).toBe(false)
    expect(needsOrigin({ method: 'OPTIONS', pathname: '/api/me', origin: null })).toBe(false)
  })

  it('un webhook de Twilio NO necesita origen (lo protege la firma)', () => {
    expect(needsOrigin({ method: 'POST', pathname: '/api/webhooks/twilio', origin: null })).toBe(false)
    expect(
      needsOrigin({ method: 'POST', pathname: '/api/webhooks/twilio/status', origin: null }),
    ).toBe(false)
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
