// A tab can outlive a Vercel deployment. Vite reports failed dynamic imports
// through this event; recover once instead of showing a stack trace or looping.
const KEY = 'onano:chunk-reload'
const COOLDOWN_MS = 60_000

export function shouldReloadChunk(
  error: unknown,
  online: boolean,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  now = Date.now(),
): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (!online || !/failed to fetch dynamically imported module|importing a module script failed|failed to load module script|not a valid javascript mime type|error loading dynamically imported module|unable to preload css/i.test(message)) return false
  try {
    const previous = storage.getItem(KEY)
    if (previous !== null && now - Number(previous) < COOLDOWN_MS) return false
    storage.setItem(KEY, String(now))
    return true
  } catch {
    // Storage may be disabled. Don't risk a reload loop.
    return false
  }
}

export function installChunkRecovery() {
  window.addEventListener('vite:preloadError', (event) => {
    try {
      if (shouldReloadChunk((event as Event & { payload?: unknown }).payload, navigator.onLine, sessionStorage)) {
        event.preventDefault()
        window.location.reload()
      }
    } catch {
      // The router's recovery screen remains available.
    }
  })
}
