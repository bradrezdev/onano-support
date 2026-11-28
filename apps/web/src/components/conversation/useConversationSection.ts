import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'

/**
 * The data of ONE section of the detail panel.
 *
 * Two rules live here, and both are about not lying to the operator:
 *
 *   1. A late answer from the PREVIOUS conversation is thrown away. The
 *      operator changes chat, the old request comes back, and without this
 *      guard the panel would show the incidents of one client next to the
 *      notes of another.
 *   2. The empty state only shows up when the authorized load FINISHED. A
 *      section that is still loading says so; a section that failed says
 *      what failed. "Nothing here" is an answer, and it is only true once
 *      the server answered.
 */

export interface SectionState<T> {
  items: T[]
  loading: boolean
  error: string | null
  /** Puts a new item at the top (the list is newest first). */
  prepend: (item: T) => void
  /** Throws an item away (a link that was removed). */
  remove: (id: string) => void
  /** Loads again from the server. */
  reload: () => void
}

export function useConversationSection<T extends { id: string }>(options: {
  conversationId: string
  /** False when the actor has no read permission for this section. */
  enabled: boolean
  path: string
}): SectionState<T> {
  const { conversationId, enabled, path } = options
  /** Everything that makes the section a DIFFERENT section. */
  const scope = `${conversationId}|${enabled}|${path}`

  const [items, setItems] = useState<T[]>([])
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [scopeLoaded, setScopeLoaded] = useState(scope)
  /** The token of the request in flight. A response with an old token dies. */
  const token = useRef(0)

  /**
   * Changing conversation empties the section BEFORE the new answer arrives:
   * the panel must never show the incidents of one client next to the notes
   * of another. React's "adjust the state when the inputs change" pattern:
   * the reset happens during the render that follows the change, not in an
   * effect, so the screen never shows one frame with the old data.
   */
  if (scopeLoaded !== scope) {
    setScopeLoaded(scope)
    setItems([])
    setError(null)
    setLoading(enabled)
  }

  useEffect(() => {
    // The token moves FIRST: any answer still on its way belongs to the
    // conversation we just left.
    const mine = ++token.current
    if (!enabled) return

    void (async () => {
      try {
        const res = await api.get<{ data: T[] }>(path)
        if (token.current !== mine) return
        setItems(res.data)
        setLoading(false)
      } catch (err) {
        if (token.current !== mine) return
        setError((err as ApiError).message)
        setLoading(false)
      }
    })()
  }, [conversationId, enabled, path, reloadKey])

  const prepend = useCallback((item: T) => {
    setItems((prev) => (prev.some((i) => i.id === item.id) ? prev : [item, ...prev]))
  }, [])

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id))
  }, [])

  const reload = useCallback(() => setReloadKey((k) => k + 1), [])

  return { items, loading, error, prepend, remove, reload }
}
