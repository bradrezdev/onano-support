import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

interface Confirmation {
  title: string
  description?: string
  confirmLabel: string
  destructive?: boolean
}
type Ask = (confirmation: Confirmation) => Promise<boolean>

// Fail closed if an isolated component is rendered without the provider.
const ConfirmContext = createContext<Ask>(async () => false)
export const useAppConfirm = () => useContext(ConfirmContext)

/** One native modal for confirmation, styled like Apollo; no custom focus trap. */
export function ConfirmProvider({ children, accountId }: { children: ReactNode; accountId?: string | null }) {
  const [active, setActive] = useState<Confirmation | null>(null)
  const pending = useRef<((result: boolean) => void) | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  const finish = useCallback((result: boolean) => {
    const resolve = pending.current
    if (!resolve) return
    pending.current = null
    if (dialogRef.current?.open) dialogRef.current.close()
    setActive(null)
    resolve(result)
  }, [])

  const confirm = useCallback<Ask>((confirmation) => {
    if (pending.current) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      pending.current = resolve
      setActive(confirmation)
    })
  }, [])

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (active && dialog && !dialog.open) {
      dialog.showModal()
      cancelRef.current?.focus()
    }
  }, [active])

  useLayoutEffect(() => { finish(false) }, [accountId, finish])

  useEffect(() => {
    const cancel = () => finish(false)
    window.addEventListener('popstate', cancel)
    return () => {
      window.removeEventListener('popstate', cancel)
      pending.current?.(false)
      pending.current = null
    }
  }, [finish])

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <dialog ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="apollo-confirm-title"
        aria-describedby={active?.description ? 'apollo-confirm-description' : undefined}
        className="apollo-confirm" onCancel={(event) => { event.preventDefault(); finish(false) }}
        onClose={() => finish(false)}>
        {active && <>
          <h2 id="apollo-confirm-title" className="text-base font-semibold text-[#383a3f]">{active.title}</h2>
          {active.description && <p id="apollo-confirm-description" className="mt-2 text-sm leading-relaxed text-slate-600">{active.description}</p>}
          <div className="mt-5 flex gap-2">
            <button type="button" className={active.destructive ? 'apollo-confirm-danger' : 'apollo-confirm-primary'} onClick={() => finish(true)}>{active.confirmLabel}</button>
            <button type="button" ref={cancelRef} className="apollo-confirm-cancel" onClick={() => finish(false)}>Cancelar</button>
          </div>
        </>}
      </dialog>
    </ConfirmContext.Provider>
  )
}
