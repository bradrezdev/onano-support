import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PasswordResetPage from './PasswordResetPage'
import LoginPage from './LoginPage'
import { captureRecoveryLink, recoveryPending } from '@/lib/recovery-link'

/**
 * La página de recuperación de contraseña.
 *
 * Estos casos fijan el contrato:
 * - El enlace del correo se pide con el correo del operador.
 * - La validación aparece CUANDO ya interactuó con el campo, no mientras
 *   escribe.
 * - La respuesta es la misma exista o no la cuenta, y también si el envío
 *   falla: la pantalla no sirve para enumerar cuentas.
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
  try {
    window.sessionStorage.clear()
  } catch {
    // Este entorno puede no traer sessionStorage.
  }
})

afterEach(() => {
  cleanup()
})

function renderReset(hash = '') {
  window.location.hash = hash
  // La página lee lo que capturó `lib/supabase.ts` antes de crear el cliente;
  // en la prueba el cliente está mockeado, así que se captura aquí.
  captureRecoveryLink()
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

  it('el mensaje del error está siempre en la página: el layout no se mueve cuando aparece', () => {
    renderReset()

    // Si el <p> del error apareciera de golpe, el layout se movería y el
    // primer clic del ratón se perdería (el mousedown inserta el error y el
    // mouseup ya no cae en el botón).
    expect(document.getElementById('reset-email-error')).toBeTruthy()
    expect(document.getElementById('reset-email-error')?.textContent).toBe('')
  })

  it('anuncia el error en una región viva, no en cada tecla', async () => {
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'no-es-un-correo' } })
    fireEvent.blur(email)

    await waitFor(() => expect(screen.getByText(/no es válido/i)).toBeTruthy())

    // Una sola región viva para toda la página: un error que APARECE se
    // anuncia; una región viva que se muestra por primera vez no se anuncia
    // de forma fiable.
    const live = document.querySelector('[aria-live="polite"]')
    expect(live).toBeTruthy()
    await waitFor(() => expect(live?.textContent).toMatch(/Correo: .*no es válido/i), {
      timeout: 2000,
    })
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

  it('responde lo MISMO aunque el envío falle: el error solo ocurre con una cuenta existente', async () => {
    // El servidor intenta mandar el correo SOLO si la cuenta existe, así que
    // un error de envío distingue «esta cuenta existe» de «esta cuenta no».
    // Enseñar el error en la pantalla convierte la página en un enumerador
    // de cuentas: la respuesta tiene que ser la misma en todos los casos.
    mockResetPasswordForEmail.mockResolvedValue({
      data: {},
      error: { message: 'Error sending recovery email' },
    })
    renderReset()

    const email = screen.getByLabelText('Correo') as HTMLInputElement
    fireEvent.change(email, { target: { value: 'ana@empresa.com' } })
    fireEvent.click(screen.getByRole('button', { name: /enviar enlace/i }))

    await waitFor(() => expect(screen.getByText(/revisa tu correo/i)).toBeTruthy())
    // Mismo texto que cuando el envío funciona: nada que distinga.
    expect(screen.getByText(/si ese correo tiene una cuenta/i)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/no se pudo enviar/i)).toBeNull()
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

describe('PasswordResetPage — enlaces vencidos y recargas', () => {
  it('un enlace ya usado avisa y deja pedir otro', () => {
    // GoTrue devuelve el error en el hash cuando el token venció o ya se usó.
    // Antes la página caía en el formulario del correo SIN decir nada: el
    // operador no tenía forma de saber que su enlace ya no servía.
    renderReset(
      '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    )

    expect(screen.getByText(/ya venció o ya se usó/i)).toBeTruthy()
    expect(screen.getByLabelText('Correo')).toBeTruthy()
    expect(screen.queryByLabelText('Nueva contraseña')).toBeNull()
  })

  it('recargar el formulario de la clave no lo pierde', async () => {
    // Primera carga: llega el enlace con los tokens.
    const first = renderReset('#access_token=abc&type=recovery')
    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    expect(recoveryPending()).toBe(true)
    first.unmount()

    // Recarga (o HMR): la URL ya no trae el hash, pero la sesión sigue viva.
    renderReset('')
    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
  })

  it('sin sesión, la recarga vuelve a pedir el enlace', async () => {
    const first = renderReset('#access_token=abc&type=recovery')
    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    first.unmount()

    mockGetSession.mockResolvedValue({ data: { session: null }, error: null })
    renderReset('')
    await waitFor(() => expect(screen.getByLabelText('Correo')).toBeTruthy())
    expect(screen.queryByLabelText('Nueva contraseña')).toBeNull()
  })

  it('al guardar la clave la marca se limpia: otra visita no pide cambiarla', async () => {
    const first = renderReset('#access_token=abc&type=recovery')
    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'una-clave-nueva' },
    })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))
    await waitFor(() => expect(screen.getByText(/contraseña cambiada/i)).toBeTruthy())
    expect(recoveryPending()).toBe(false)
    first.unmount()

    renderReset('')
    expect(screen.getByLabelText('Correo')).toBeTruthy()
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
