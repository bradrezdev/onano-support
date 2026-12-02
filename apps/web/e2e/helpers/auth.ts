import { test as base, expect, type Page, type StorageState } from '@playwright/test'

/**
 * Authentication helper: sign in via the Login page UI. Requires a
 * working admin user. Set E2E_EMAIL + E2E_PASSWORD in the environment
 * for the protected tests.
 */
export async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login')
  // El formulario esta en español: el locator tiene que aceptar las dos
  // lenguas (el login en ingles nunca se habia ejercido desde la suite).
  await page.getByLabel(/correo|email/i).fill(email)
  await page.getByLabel(/contraseña|password/i).fill(password)
  await page.getByRole('button', { name: /entrar|sign in|iniciar/i }).click()
  // Wait for redirect away from /login.
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 })
}

/**
 * El login se hace UNA VEZ por worker y la sesion se REUTILIZA.
 *
 * Por que: desde el corte de identidad, la API limita los intentos de
 * login por correo (8 cada 15 minutos: es un control de fuerza bruta y
 * cuenta TODOS los intentos, tambien los exitosos). Una suite que entra en
 * cada prueba se parece a un ataque de fuerza bruta: la API responde 429 y
 * las pruebas fallan por el limite, no por la app. Un navegador de verdad
 * tampoco entra 18 veces: guarda la cookie.
 */
export const test = base.extend<{ signedInPage: Page }, { authState: StorageState }>({
  authState: [
    async ({ browser }, provide) => {
      const email = process.env.E2E_EMAIL
      const password = process.env.E2E_PASSWORD
      test.skip(!email || !password, 'E2E_EMAIL/E2E_PASSWORD not set — skipping protected route')
      const context = await browser.newContext()
      const page = await context.newPage()
      await signIn(page, email!, password!)
      const state = await context.storageState()
      await context.close()
      await provide(state)
    },
    { scope: 'worker' },
  ],
  // The fixture callback is deliberately NOT named `use` (nor anything starting
  // with "use"): the linter reads such a name as a React hook, and this file
  // is not a React component (oxlint: react-hooks/rules-of-hooks).
  signedInPage: async ({ page, authState }, provide) => {
    await page.context().addCookies(authState.cookies)
    await provide(page)
  },
})

export { expect }
