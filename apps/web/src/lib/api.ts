/**
 * Typed fetch wrapper for the Next.js backend at apps/api.
 * The CRM authenticates with its own opaque session cookie, so every request
 * carries the cookie and never a bearer token.
 */

export class ApiError extends Error {
  status: number
  code: string
  details?: unknown

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

const BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')

/** Exported so the auth store can reach /api/me before apiFetch is usable. */
export const API_BASE_URL = BASE

function apiUrl(path: string) {
  const url = path.startsWith('http') ? path : BASE + path
  const origin = new URL(BASE || window.location.origin, window.location.origin).origin
  if (new URL(url,window.location.origin).origin !== origin) throw new Error('Untrusted API origin')
  return url
}
function onRejected(status: number) {
  if (status === 401) window.dispatchEvent(new Event('crm:session-expired'))
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const url = apiUrl(path)
  const { json, headers, ...rest } = init
  const finalHeaders: Record<string, string> = {
    ...(rest.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...(headers as Record<string, string> | undefined),
  }

  const res = await fetch(url, {
    ...rest,
    credentials: 'include' as const,
    headers: finalHeaders,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })

  if (!res.ok) {
    onRejected(res.status)
    type ErrorBody = { code?: string; message?: string; details?: unknown }
    let body: ErrorBody | null = null
    try {
      body = (await res.json()) as ErrorBody
    } catch {
      // ignore parse errors
    }
    throw new ApiError(
      res.status,
      body?.code ?? 'unknown',
      body?.message ?? `HTTP ${res.status}`,
      body?.details,
    )
  }

  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export const api = {
  get: <T>(path: string) => apiFetch<T>(path),
  post: <T>(path: string, json?: unknown) => apiFetch<T>(path, { method: 'POST', json }),
  put: <T>(path: string, json?: unknown) => apiFetch<T>(path, { method: 'PUT', json }),
  patch: <T>(path: string, json?: unknown) => apiFetch<T>(path, { method: 'PATCH', json }),
  del: <T>(path: string) => apiFetch<T>(path, { method: 'DELETE' }),
  /** Binary response (an attachment): bytes + the headers that describe them. */
  getRaw: (path: string) => apiFetchRaw(path),
}

/**
 * A binary response: the bytes plus the headers the API used to describe them.
 *
 * The API serves the attachment itself (not a signed URL that outlives the
 * permission), so the browser carries the session cookie on every single
 * request and the API re-checks the authorization each time.
 */
export interface RawFile {
  blob: Blob
  contentType: string
  contentDisposition: string | null
}

/**
 * Fetches raw bytes through the same client (same token, same error shape).
 *
 * `api.get` is untouched: it parses JSON, which is what every other caller
 * wants. This one hands the body over untouched.
 */
export async function apiFetchRaw(
  path: string,
  init: RequestInit = {},
): Promise<RawFile> {
  const url = apiUrl(path)
  const { headers, ...rest } = init

  const res = await fetch(url, {
    ...rest,
    credentials: 'include' as const,
    headers: {
      ...(headers as Record<string, string> | undefined),
    },
  })

  if (!res.ok) {
    onRejected(res.status)
    type ErrorBody = { code?: string; message?: string }
    let body: ErrorBody | null = null
    try {
      body = (await res.json()) as ErrorBody
    } catch {
      // ignore parse errors
    }
    throw new ApiError(
      res.status,
      body?.code ?? 'unknown',
      body?.message ?? `HTTP ${res.status}`,
    )
  }

  return {
    blob: await res.blob(),
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    contentDisposition: res.headers.get('content-disposition'),
  }
}
