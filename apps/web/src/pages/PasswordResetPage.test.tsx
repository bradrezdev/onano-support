import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PasswordResetPage from './PasswordResetPage'
import LoginPage from './LoginPage'

/**
 * La página de recuperación de contraseña.
 *
 * Estos casos fijan el contrato:
 * - El enlace del correo se pide con el correo del operador.
 * - La validación aparece CUANDO ya interactuó con el campo, no mientras
 *   escribe.
 * - La respuesta es la misma exista o no la cuenta: la pantalla no sirve
 *   para enumerar cuentas.
 * - El enlace de recuperación (tokens en el hash) cambia la página al
 *   formulario de la contraseña nueva, y al guardarla cambia la contraseña.
 */

const mockResetPasswordForEmail = vi.fn()
const mockUpdateUser = vi.fn()
const mockGetSession = vi.fn()
const mockOnAuthStateChange = vi.fn()

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      resetPasswordForEmail: (...args: unknown[]) => mockResetPasswordForEmail(...args),
      updateUser: (...args: unknown[]) => mockUpdateUser(...args),
      getSession: (...args: unknown[]) => mockGetSession(...args),
      onAuthStateChange: (...args: unknown[]) => mockOnAuthStateChange(...args),
    },
  },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    session: null,
    signIn: vi.fn(),
    signUp: vi.fn(),
  }),
}))

beforeEach(() => {
  mockResetPasswordForEmail.mockReset()
  mockUpdateUser.mockReset()
  mockGetSession.mockReset()
  mockOnAuthStateChange.mockReset()
  mockOnAuthStateChange.mockReturnValue({
    data: { subscription: { unsubscribe: vi.fn() } },
  })
  mockResetPasswordForEmail.mockResolvedValue({ data: {}, error: null })
  mockUpdateUser.mockResolvedValue({ data: {}, error: null })
  mockGetSession.mockResolvedValue({ data: { session: { user: { id: 'u-1' } } }, error: null })
  window.location.hash = ''
})

afterEach(() => {
  cleanup()
})

function renderReset(hash = '') {
  window.location.hash = hash
  return render(
    <MemoryRouter initialEntries={['/recuperar-clave']}>
      <Routes>
        <Route path="/recuperar-clave" element={<PasswordResetPage />} />
        <Route path="/inbox" element={<div>El CRM</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('PasswordResetPage — pedir el enlace', () => {
  it('pide el correo con un formulario semántico', () => {
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    expect(email.type).toBe('email')
    expect(email.required).toBe(true)
    // `username` es lo que reconocen los gestores de contraseñas.
    expect(email.getAttribute('autocomplete')).toBe('username')
    expect(screen.getByRole('button', { name: /enviar enlace/i })).toBeTruthy()
  })

  it('no regaña mientras se escribe: el error aparece al salir del campo', async () => {
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'no-es-un-correo' } })

    expect(screen.queryByText(/no es válido/i)).toBeNull()

    fireEvent.blur(email)
    await waitFor(() => expect(screen.getByText(/no es válido/i)).toBeTruthy())
    expect(email.getAttribute('aria-invalid')).toBe('true')
  })

  it('el error desaparece en cuanto el correo queda bien', async () => {
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'no-es-un-correo' } })
    fireEvent.blur(email)
    await waitFor(() => expect(screen.getByText(/no es válido/i)).toBeTruthy())

    fireEvent.change(email, { target: { value: 'ana@empresa.com' } })
    await waitFor(() => expect(screen.queryByText(/no es válido/i)).toBeNull())
  })

  it('envía el enlace y confirma sin decir si el correo existe', async () => {
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'ana@empresa.com' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar enlace/i }))

    await waitFor(() =>
      expect(mockResetPasswordForEmail).toHaveBeenCalledWith('ana@empresa.com', {
        redirectTo: `${window.location.origin}/recuperar-clave`,
      }),
    )
    await waitFor(() => expect(screen.getByText(/revisa tu correo/i)).toBeTruthy())
    // La misma respuesta exista o no la cuenta.
    expect(screen.getByText(/si ese correo tiene una cuenta/i)).toBeTruthy()
  })

  it('un correo inválido no llega al servidor y el foco queda en el campo', async () => {
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'nada' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar enlace/i }))

    await waitFor(() => expect(screen.getByText(/no es válido/i)).toBeTruthy())
    expect(mockResetPasswordForEmail).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(email)
  })

  it('si el envío falla, lo dice sin inventar una confirmación', async () => {
    mockResetPasswordForEmail.mockResolvedValue({
      data: {},
      error: { message: 'Error sending recovery email' },
    })
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'ana@empresa.com' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar enlace/i }))

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/no se pudo enviar/i),
    )
    expect(screen.queryByText(/revisa tu correo/i)).toBeNull()
  })
})

describe('PasswordResetPage — la contraseña nueva', () => {
  it('el enlace de recuperación cambia la página al formulario de la clave', async () => {
    renderReset('#access_token=abc&type=recovery&expires_in=3600')

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    expect(password.getAttribute('autocomplete')).toBe('new-password')
    expect(password.required).toBe(true)
  })

  it('el botón de mostrar contraseña cambia el tipo del campo', async () => {
    renderReset('#type=recovery')

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    expect(password.type).toBe('password')

    const toggle = screen.getByRole('button', { name: /mostrar la contraseña/i })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)

    expect((screen.getByLabelText('Nueva contraseña') as HTMLInputElement).type).toBe('text')
    expect(
      screen.getByRole('button', { name: /ocultar la contraseña/i }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('guarda la contraseña nueva y lo confirma', async () => {
    renderReset('#type=recovery')

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'una-clave-nueva' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() =>
      expect(mockUpdateUser).toHaveBeenCalledWith({ password: 'una-clave-nueva' }),
    )
    await waitFor(() => expect(screen.getByText(/contraseña cambiada/i)).toBeTruthy())
  })

  it('sin sesión de recuperación no se cambia nada: se pide un enlace nuevo', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null })
    renderReset('#type=recovery')

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'una-clave-nueva' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() => expect(mockUpdateUser).not.toHaveBeenCalled())
    await waitFor(() => expect(screen.getByLabelText('Correo')).toBeTruthy())
  })

  it('una clave corta se rechaza en el campo, no en el servidor', async () => {
    renderReset('#type=recovery')

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'corta' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() => expect(screen.getByText(/al menos 6 caracteres/i)).toBeTruthy())
    expect(mockUpdateUser).not.toHaveBeenCalled()
  })
})

describe('LoginPage — el enlace a la recuperación', () => {
  it('el login ofrece el camino de vuelta a la contraseña', () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/recuperar-clave" element={<div>Recuperación</div>} />
        </Routes>
      </MemoryRouter>,
    )

    const link = screen.getByRole('link', { name: /olvidaste tu contraseña/i })
    expect(link.getAttribute('href')).toBe('/recuperar-clave')
  })
})
