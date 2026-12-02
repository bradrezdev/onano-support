import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  statusCallbackUrl,
  twilioErrorCode,
  twilioSettings,
  whatsappAddress,
  TwilioNotConfiguredError,
} from './twilio'

const ENV_KEYS = [
  'TWILIO_ACCOUNT_SID',
  'TWILIO_API_KEY',
  'TWILIO_API_SECRET',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_WHATSAPP_FROM',
  'WEBHOOK_BASE_URL',
]
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key]
  process.env.TWILIO_ACCOUNT_SID = 'AC123'
  process.env.TWILIO_API_KEY = 'SK123'
  process.env.TWILIO_API_SECRET = 'secreto'
  process.env.TWILIO_AUTH_TOKEN = 'token'
  process.env.TWILIO_WHATSAPP_FROM = '+12058946147'
  delete process.env.WEBHOOK_BASE_URL
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

describe('configuración de Twilio', () => {
  it('exige TODAS las credenciales: una a medias no sirve', () => {
    delete process.env.TWILIO_AUTH_TOKEN
    expect(() => twilioSettings()).toThrow(TwilioNotConfiguredError)
    try {
      twilioSettings()
    } catch (error) {
      expect((error as TwilioNotConfiguredError).missing).toContain('TWILIO_AUTH_TOKEN')
    }
  })

  it('añade el prefijo de canal al número emisor', () => {
    expect(twilioSettings().from).toBe('whatsapp:+12058946147')
  })

  it('no duplica el prefijo si ya viene', () => {
    process.env.TWILIO_WHATSAPP_FROM = 'whatsapp:+12058946147'
    expect(twilioSettings().from).toBe('whatsapp:+12058946147')
  })
})

describe('direcciones de WhatsApp', () => {
  it('antepone el prefijo y quita el que venga', () => {
    expect(whatsappAddress('+525551234567')).toBe('whatsapp:+525551234567')
    expect(whatsappAddress('whatsapp:+525551234567')).toBe('whatsapp:+525551234567')
  })
})

describe('URL de estado', () => {
  it('se arma sobre la URL pública', () => {
    process.env.WEBHOOK_BASE_URL = 'https://crm.example.com'
    expect(statusCallbackUrl()).toBe('https://crm.example.com/api/webhooks/twilio/status')
  })

  it('sin URL pública no se pide el estado: el envío funciona igual', () => {
    expect(statusCallbackUrl()).toBeUndefined()
  })

  it('una URL pública inválida no rompe el envío', () => {
    process.env.WEBHOOK_BASE_URL = 'no es una url'
    expect(statusCallbackUrl()).toBeUndefined()
  })
})

describe('código de error de Twilio', () => {
  it('lee el código numérico si lo hay', () => {
    expect(twilioErrorCode({ code: 63016 })).toBe(63016)
    expect(twilioErrorCode({ code: 'x' })).toBeNull()
    expect(twilioErrorCode(new Error('boom'))).toBeNull()
  })
})
