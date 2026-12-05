import { Outlet, useLocation } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { Topbar } from './Topbar'
import { ToastProvider } from '@/components/ui/Toast'

export function AppShell() {
  const { pathname } = useLocation()
  const chatOpen = /^\/inbox\/.+/.test(pathname)

  return (
    <ToastProvider chatOpen={chatOpen}>
      <div className="flex h-dvh min-h-0 overflow-hidden">
        <Sidebar />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className={chatOpen ? 'hidden shrink-0 lg:block' : 'shrink-0'}><Topbar /></div>
          <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-[#f4f6f7] p-2 sm:p-4">
            <Outlet />
          </main>
          <Sidebar mobile />
        </div>
      </div>
    </ToastProvider>
  )
}
