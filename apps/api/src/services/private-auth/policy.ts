// The CRM authenticates against crm_identity only. There is no legacy mode.
export function webOrigin(raw = process.env.CRM_WEB_ORIGIN) {
  if (!raw) throw new Error('Missing CRM_WEB_ORIGIN')
  const u = new URL(raw)
  const dev = process.env.NODE_ENV !== 'production' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname)
  if (u.origin !== raw || !(u.protocol === 'https:' || (dev && u.protocol === 'http:'))) {
    throw new Error('CRM_WEB_ORIGIN must be an exact secure origin')
  }
  return u.origin
}
export const trustedOrigin = (req: Request, expected = webOrigin()) => req.headers.get('origin') === expected
export const cookieName = (secure: boolean) => secure ? '__Host-crm-session' : 'crm-dev-session'
export const sessionSeconds = 180 * 24 * 60 * 60
// A session can outlive months of regular use without rewriting its row for
// every poll. The database applies the same minimum renewal interval.
export const sessionRenewalIntervalSeconds = 24 * 60 * 60
export function sessionToken(header: string | null, secure: boolean) {
  const prefix = cookieName(secure) + '='
  const hits = (header ?? '').split(';').map(x => x.trim()).filter(x => x.startsWith(prefix))
  const token = hits[0]?.slice(prefix.length) ?? ''
  return hits.length === 1 && /^[\w-]{43}$/.test(token) ? token : null
}
export function sessionCookie(value: string, secure: boolean) {
  return cookieName(secure)+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+(value ? sessionSeconds : 0)+(secure ? '; Secure' : '')
}
