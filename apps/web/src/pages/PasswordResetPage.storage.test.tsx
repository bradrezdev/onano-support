import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PasswordResetPage from './PasswordResetPage'

/**
 * Higiene de la contraseña nueva: la contraseña que el operador escribe no
 * puede quedar en el almacenamiento del navegador. El único cliente HTTP que
 * la recibe es la API del CRM.
 *
 * El jsdom de este proyecto no trae `localStorage`, así que se instala uno
 * que registra TODO lo que se escribe. La aserción mira las escrituras, no
 * solo el estado final: una contraseña que se borrara después también sería
 * una fuga.
 */

const writes: string[] = []

function installStorage() {
  const store = new Map<string, string>()
  const fake = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes.push(`${k}=${v}`)
      store.set(k, v)
    },
    removeItem: (k: string) => {
      writes.push(`remove:${k}`)
      store.delete(k)
    },
    clear: () => {
      writes.push('clear')
      store.clear()
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  }
  Object.defineProperty(window, 'localStorage', { value: fake, configurable: true })
}

const mockPost = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    post: (...args: unknown[]) => mockPost(...args),
  },
}))

beforeEach(() => {
  writes.length = 0
  installStorage()
  mockPost.mockReset()
  mockPost.mockResolvedValue(new Response(null, { status: 204 }))
  window.location.hash = '#reset=' + 'a'.repeat(43)
})

afterEach(() => {
  cleanup()
})

describe('PasswordResetPage — higiene de la contraseña', () => {
  it('nunca escribe la contraseña nueva en el almacenamiento del navegador', async () => {
    render(
      <MemoryRouter initialEntries={['/recuperar-clave']}>
        <Routes>
          <Route path="/recuperar-clave" element={<PasswordResetPage />} />
        </Routes>
      </MemoryRouter>,
    )

    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'Aa1!Secreto-9931' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/identity/reset', {
        token: 'a'.repeat(43),
        password: 'Aa1!Secreto-9931',
      }),
    )
    await waitFor(() => expect(screen.getByText(/contraseña cambiada/i)).toBeTruthy())

    expect(writes.join('\n')).not.toContain('Secreto-9931')
  })
})
