import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react'

type Tone = 'success' | 'error' | 'info'
type Notice = { id: number; message: string; tone: Tone }
type Notify = (message: string, tone?: Tone) => void

const ToastContext = createContext<Notify>(() => {})

export function useToast() {
  return useContext(ToastContext)
}

const icons = { success: CheckCircle2, error: CircleAlert, info: Info }

export function ToastProvider({ children, chatOpen = false, accountId }: { children: ReactNode; chatOpen?: boolean; accountId?: string | null }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  const last = useRef<{ message: string; tone: Tone; at: number } | null>(null)
  const nextId = useRef(0)
  const remove = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) clearTimeout(timer)
    timers.current.delete(id)
    setNotices((items) => items.filter((item) => item.id !== id))
  }, [])

  const toast = useCallback<Notify>((message, tone = 'info') => {
    const at = Date.now()
    if (last.current?.message === message && last.current.tone === tone && at - last.current.at < 1500) return
    last.current = { message, tone, at }
    const id = ++nextId.current
    setNotices((items) => [...items, { id, message, tone }].slice(-3))
    timers.current.set(id, setTimeout(() => remove(id), tone === 'error' ? 9000 : 6000))
  }, [remove])

  useEffect(() => {
    const active = timers.current
    return () => {
      for (const timer of active.values()) clearTimeout(timer)
      active.clear()
    }
  }, [])

  // Login success may survive null → authenticated. Notices from the previous
  // account must not be visible after logout or an account switch.
  const previousAccount = useRef(accountId)
  useLayoutEffect(() => {
    if (previousAccount.current && previousAccount.current !== accountId) {
      for (const timer of timers.current.values()) clearTimeout(timer)
      timers.current.clear()
      last.current = null
      setNotices([])
    }
    previousAccount.current = accountId
  }, [accountId])

  const latest = notices.at(-1)
  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="sr-only" role="status" aria-atomic="true">{latest?.tone !== 'error' ? latest?.message : ''}</div>
      <div className="sr-only" role="alert" aria-atomic="true">{latest?.tone === 'error' ? latest.message : ''}</div>
      <div aria-label="Avisos" className="apollo-toast-viewport" data-chat-open={chatOpen || undefined}>
        {notices.map(({ id, message, tone }) => {
          const Icon = icons[tone]
          return (
            <div key={id} className="apollo-toast" data-tone={tone}>
              <span className="apollo-toast-badge"><Icon size={16} aria-hidden="true" /></span>
              <span className="min-w-0 flex-1 break-words">{message}</span>
              <button type="button" aria-label="Cerrar aviso" onClick={() => remove(id)} className="apollo-toast-close"><X size={15} aria-hidden="true" /></button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}
