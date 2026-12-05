import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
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

export function ToastProvider({ children, chatOpen = false }: { children: ReactNode; chatOpen?: boolean }) {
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

  const latest = notices.at(-1)
  const position = chatOpen ? 'top-[max(0.75rem,env(safe-area-inset-top))] lg:top-auto' : 'bottom-[calc(4rem+env(safe-area-inset-bottom))]'
  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="sr-only" role="status" aria-atomic="true">{latest?.tone !== 'error' ? latest?.message : ''}</div>
      <div className="sr-only" role="alert" aria-atomic="true">{latest?.tone === 'error' ? latest.message : ''}</div>
      <div aria-label="Avisos" className={`pointer-events-none fixed inset-x-3 z-50 flex flex-col gap-2 lg:bottom-4 lg:left-auto lg:right-4 lg:w-[24rem] ${position}`}>
        {notices.map(({ id, message, tone }) => {
          const Icon = icons[tone]
          const color = tone === 'error' ? 'text-red-700' : tone === 'success' ? 'text-emerald-700' : 'text-sky-700'
          return (
            <div key={id} className="pointer-events-auto flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 shadow-lg">
              <Icon size={18} className={`mt-0.5 shrink-0 ${color}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words pt-0.5">{message}</span>
              <button type="button" aria-label="Cerrar aviso" onClick={() => remove(id)} className="grid min-h-8 min-w-8 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600"><X size={16} aria-hidden="true" /></button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}
