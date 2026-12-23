/** Loading feedback without exposing placeholder data to assistive technology. */
export function LoadingSkeleton({label = 'Cargando…', variant = 'page'}: {
  label?: string
  variant?: 'page' | 'list' | 'chat'
}) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className={variant === 'chat' ? 'flex min-h-0 flex-1 flex-col rounded-2xl bg-white p-4' : 'space-y-3 rounded-2xl bg-white p-4'}>
      <span className="sr-only">{label}</span>
      {variant === 'chat' ? (
        <div aria-hidden="true" className="flex flex-1 flex-col motion-safe:animate-pulse">
          <div className="mx-auto h-12 w-12 rounded-full bg-slate-200" />
          <div className="mx-auto mt-2 h-3 w-28 rounded-full bg-slate-200" />
          <div className="mt-auto space-y-3 py-5">
            <div className="h-10 w-2/3 rounded-2xl bg-slate-100" />
            <div className="ml-auto h-10 w-1/2 rounded-2xl bg-blue-50" />
            <div className="h-10 w-3/5 rounded-2xl bg-slate-100" />
          </div>
          <div className="h-10 rounded-full bg-slate-100" />
        </div>
      ) : (
        <div aria-hidden="true" className="space-y-3 motion-safe:animate-pulse">
          {variant === 'page' && <><div className="h-6 w-40 rounded-lg bg-slate-200" /><div className="h-3 w-2/3 rounded-full bg-slate-100" /></>}
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="flex h-12 items-center gap-3 rounded-xl bg-slate-50 px-3">
              <div className="h-8 w-8 shrink-0 rounded-full bg-slate-200" />
              <div className="flex-1 space-y-2"><div className="h-3 w-2/5 rounded-full bg-slate-200" /><div className="h-2 w-3/5 rounded-full bg-slate-100" /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
