import { defineConfig } from 'vitest/config'
import path from 'node:path'

/**
 * Suite de integración contra una instancia real (base efímera de Supabase en
 * CI). Va aparte de la suite unitaria a propósito: estas pruebas necesitan
 * una base, una API viva y credenciales sintéticas, y no deben contar como
 * "pruebas ejecutadas" cuando el entorno no las tiene.
 *
 *   pnpm --filter @crm/api test:integration
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: ['integration/**/*.test.ts'],
    // La suite escribe registros reales: solo puede correr contra una
    // instancia local. El guard detiene la corrida si el destino no lo es.
    globalSetup: ['integration/global-setup.ts'],
    globals: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Las suites comparten la MISMA base y hacen login a la vez. El hash
    // argon2 de la API esta limitado a dos verificaciones concurrentes por
    // proceso (para acotar la memoria nativa), asi que un tercer login
    // simultaneo recibe 429 y la suite falla sin motivo real. Ademas, las
    // suites se pisan los datos sinteticos: corren de una en una.
    fileParallelism: false,
  },
})
