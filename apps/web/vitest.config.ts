import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'node:path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // La política de contraseña es UN solo módulo y lo consultan la API y
      // la SPA: dos copias de la regla divergen (y ya divergieron).
      '@policy': path.resolve(__dirname, '../api/src/services/private-auth/password-policy.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
  },
})
