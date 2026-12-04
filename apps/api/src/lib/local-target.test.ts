import { describe, it, expect } from 'vitest'
import { hostOf, isLocalTarget } from './local-target'

describe('el destino local', () => {
  it('reconoce los hosts de una instancia desechable', () => {
    expect(isLocalTarget('postgresql://postgres:pw@127.0.0.1:54322/postgres')).toBe(true)
    expect(isLocalTarget('postgresql://postgres:pw@localhost:54322/postgres')).toBe(true)
    expect(isLocalTarget('postgresql://postgres:pw@[::1]:54322/postgres')).toBe(true)
  })

  it('rechaza el proyecto del CRM en la nube', () => {
    // La conexión directa del proyecto y la del pooler: las dos apuntan a la
    // base de datos real del producto.
    expect(isLocalTarget('postgresql://postgres:pw@db.nlhfnryxvpzqynvyiduw.supabase.co:5432/postgres')).toBe(
      false,
    )
    expect(
      isLocalTarget('postgresql://crm_auth_runtime.nlhfnryxvpzqynvyiduw@aws-0-us-east-1.pooler.supabase.com:5432/postgres'),
    ).toBe(false)
    expect(isLocalTarget('https://nlhfnryxvpzqynvyiduw.supabase.co')).toBe(false)
  })

  it('trata una URL inválida o ausente como no local', () => {
    expect(isLocalTarget(undefined)).toBe(false)
    expect(isLocalTarget('')).toBe(false)
    expect(isLocalTarget('no-es-una-url')).toBe(false)
  })

  it('extrae el host sin fallar con una URL inválida', () => {
    expect(hostOf('postgresql://postgres:pw@127.0.0.1:54322/postgres')).toBe('127.0.0.1')
    expect(hostOf('no-es-una-url')).toBe('')
  })
})
