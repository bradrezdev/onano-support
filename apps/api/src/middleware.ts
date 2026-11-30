import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { webOrigin } from './services/private-auth/policy'

/**
 * Per-route CORS middleware for the API. The web SPA runs on
 * `http://localhost:5173` (Vite dev) or a separate origin in prod; this
 * middleware sets Access-Control-Allow-* on every `/api/*` response so
 * cross-origin fetch from the SPA does not throw "Load failed".
 *
 * The only allowed origin is CRM_WEB_ORIGIN: the CRM authenticates with its
 * own cookie, so a wildcard would leak the session to any site.
 */

export function middleware(request: NextRequest) {
  const origin = webOrigin()
  if (!['GET','HEAD'].includes(request.method) &&
      !request.nextUrl.pathname.startsWith('/api/webhooks/twilio') &&
      request.headers.get('origin') !== origin) {
    return NextResponse.json({code:'origin_rejected'}, {status:403})
  }
  // For preflight: respond directly with the allow-* headers and 204.
  if (request.method === 'OPTIONS') {
    return new NextResponse(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type, x-twilio-signature',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      },
    })
  }

  // For real requests: forward through, then add CORS headers to the response.
  const res = NextResponse.next()
  res.headers.set('Access-Control-Allow-Origin', origin)
  res.headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
  res.headers.set('Access-Control-Allow-Headers', 'content-type, x-twilio-signature')
  res.headers.set('Access-Control-Allow-Credentials', 'true')
  res.headers.set('Vary', 'Origin')
  res.headers.set('Cache-Control','private, no-store')
  return res
}

export const config = {
  matcher: '/api/:path*',
}
