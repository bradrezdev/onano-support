import { Suspense, useEffect, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { Topbar } from './Topbar'
import { useChatVisualViewport } from './useChatVisualViewport'
import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton'
import { api } from '@/lib/api'
import { canWith } from '@/lib/permissions'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { useAuthStore } from '@/stores/auth'
import { CONVERSATION_READ_EVENT } from '@/lib/conversations'

export function AppShell() {
  const { pathname } = useLocation()
  const chatOpen = /^\/inbox\/.+/.test(pathname)
  const isInbox = /^\/inbox(?:\/|$)/.test(pathname)
  const shellRef = useRef<HTMLDivElement>(null)
  useChatVisualViewport(shellRef, chatOpen)

  const profile = useAuthStore((s) => s.profile)
  const mayRead = canWith(profile, 'conversation.read')
  const agentId = profile?.id
  const [unread, setUnread] = useState<{ agentId: string; value: boolean }>()
  const request = useRef(0)

  async function refreshUnread() {
    if (!mayRead || !agentId || document.hidden) return
    const sequence = ++request.current
    const { data } = await api.get<{ data: { has_unread: boolean } }>('/api/conversations/unread')
    if (sequence === request.current) setUnread({ agentId, value: data.has_unread })
  }

  useEffect(() => {
    const refresh = () => { void refreshUnread().catch(() => {}) }
    refresh()
    window.addEventListener(CONVERSATION_READ_EVENT, refresh)
    return () => {
      request.current++
      window.removeEventListener(CONVERSATION_READ_EVENT, refresh)
    }
  }, [mayRead, agentId])
  useLiveRefresh(refreshUnread, { intervalMs: 10000, enabled: mayRead })

  const hasUnread = mayRead && unread?.agentId === agentId && unread?.value === true

  return (
      <div ref={shellRef} data-chat-open={chatOpen || undefined} data-appearance={isInbox ? 'chat' : 'apollo'} className="app-shell flex h-dvh min-h-0 overflow-hidden">
        <Sidebar hasUnread={hasUnread} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="hidden shrink-0 lg:block" data-desktop-topbar><Topbar /></div>
          <main className={`min-h-0 min-w-0 flex-1 ${chatOpen ? 'overflow-hidden bg-white p-0 sm:bg-[#f4f6f7] sm:p-4' : isInbox ? 'overflow-y-auto bg-white p-0 sm:bg-[#f4f6f7] sm:p-4' : 'overflow-y-auto bg-[#f4f6f7] p-4'}`}>
            <Suspense fallback={<LoadingSkeleton variant={chatOpen ? 'chat' : 'page'} />}><Outlet /></Suspense>
          </main>
          <Sidebar mobile hasUnread={hasUnread} />
        </div>
      </div>
  )
}
