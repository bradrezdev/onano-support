import { Suspense, useEffect } from 'react'
import { RouterProvider } from 'react-router-dom'
import { useAuthStore } from '@/stores/auth'
import { LoadingSkeleton } from '@/components/ui/LoadingSkeleton'
import { router } from '@/router'

export default function App() {
  const hydrate = useAuthStore((s) => s.hydrate)

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  return <Suspense fallback={<LoadingSkeleton />}><RouterProvider router={router} /></Suspense>
}