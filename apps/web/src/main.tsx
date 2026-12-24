import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './apollo.css'
import App from './App'
import { installChunkRecovery } from '@/lib/chunkRecovery'
import { ToastProvider } from '@/components/ui/Toast'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import { useAuthStore } from '@/stores/auth'

installChunkRecovery()

function AppProviders() {
  const accountId = useAuthStore((state) => state.user?.id ?? null)
  return <ToastProvider accountId={accountId}><ConfirmProvider accountId={accountId}><App /></ConfirmProvider></ToastProvider>
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProviders />
  </StrictMode>,
)