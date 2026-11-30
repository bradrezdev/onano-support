import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import PasswordResetPage from './PasswordResetPage'
import LoginPage from './LoginPage'

/**
 * La página de recuperación de contraseña (identidad privada).
 *
 * Estos casos fijan el contrato:
 * - El enlace del correo se pide con el correo del operador.
 * - La validación aparece CUANDO ya interactuó con el campo, no mientras
 *   escribe.
 * - La respuesta es la misma exista o no la cuenta, y también si el envío
 *   falla: la pantalla no sirve para enumerar cuentas.
 * - El token del enlace (en el hash) cambia la página al formulario de la
 *   contraseña nueva, y al guardarla la API la consume una sola vez.
 */

const mockPost = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    post: (...args: unknown[]) => mockPost(...args),
  },
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    session: null,
    signIn: vi.fn(),
  }),
}))

beforeEach(() => {
  mockPost.mockReset()
  mockPost.mockResolvedValue(new Response(null, { status: 204 }))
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
        <Route path="/login" element={<div>Entrar</div>} />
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
      expect(mockPost).toHaveBeenCalledWith('/api/identity/forgot', { email: 'ana@empresa.com' }),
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
    expect(mockPost).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(email)
  })

  it('responde lo MISMO aunque el envío falle: el error solo ocurre con una cuenta existente', async () => {
    // El servidor intenta mandar el correo SOLO si la cuenta existe, así que
    // un error de envío distingue «esta cuenta existe» de «esta cuenta no».
    // Enseñar el error en la pantalla convierte la página en un enumerador
    // de cuentas: la respuesta tiene que ser la misma en todos los casos.
    mockPost.mockRejectedValue(new Error('Private recovery mail not configured'))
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
  const token = 'a'.repeat(43)

  it('el enlace de recuperación cambia la página al formulario de la clave', async () => {
    renderReset('#reset=' + token)

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    expect(password.getAttribute('autocomplete')).toBe('new-password')
    expect(password.required).toBe(true)
  })

  it('el token sale de la URL en cuanto se lee', async () => {
    renderReset('#reset=' + token)

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    expect(window.location.hash).toBe('')
  })

  it('el botón de mostrar contraseña cambia el tipo del campo', async () => {
    renderReset('#reset=' + token)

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
    renderReset('#reset=' + token)

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'Aa1!una-clave-nueva' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/identity/reset', {
        token,
        password: 'Aa1!una-clave-nueva',
      }),
    )
    await waitFor(() => expect(screen.getByText(/contraseña cambiada/i)).toBeTruthy())
  })

  it('una clave corta se rechaza en el campo, no en el servidor', async () => {
    renderReset('#reset=' + token)

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'corta' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() => expect(screen.getByText(/al menos 10 caracteres/i)).toBeTruthy())
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('una clave sin mayúscula, número o símbolo se rechaza en el campo', async () => {
    renderReset('#reset=' + token)

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'todasminusculas' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() =>
      expect(screen.getByText(/necesita al menos una mayúscula/i)).toBeTruthy(),
    )
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('un enlace que ya no sirve avisa y deja pedir otro', async () => {
    mockPost.mockRejectedValue(new Error('invalid_link'))
    renderReset('#reset=' + token)

    await waitFor(() => expect(screen.getByLabelText('Nueva contraseña')).toBeTruthy())
    const password = screen.getByLabelText('Nueva contraseña') as HTMLInputElement
    fireEvent.change(password, { target: { value: 'Aa1!una-clave-nueva' } })
    fireEvent.click(screen.getByRole('button', { name: /guardar la nueva contraseña/i }))

    await waitFor(() =>
      expect(screen.getByText(/no se pudo cambiar la contraseña/i)).toBeTruthy(),
    )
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
