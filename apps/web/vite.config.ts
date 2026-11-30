import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import path from 'node:path'

// https://vite.dev/config/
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
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
})