import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import PasswordResetPage from './PasswordResetPage'
afterEach(()=>{cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); history.replaceState({},'', '/')})
it('scrubs the private fragment and submits the one-use token only with a new password',async()=>{
  const token='a'.repeat(43)
  history.replaceState({},'', '/recuperar-clave#reset='+token)
  const fetch=vi.fn().mockResolvedValue(new Response(null,{status:204}));vi.stubGlobal('fetch',fetch)
  render(<MemoryRouter><PasswordResetPage/></MemoryRouter>)
  expect(window.location.hash).toBe('')
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Nueva contraseña'),{target:{value:'Aa1!synthetic passphrase'}})
  fireEvent.click(screen.getByRole('button',{name:'Guardar la nueva contraseña'}))
  await waitFor(()=>expect(screen.getByText('Contraseña cambiada')).toBeTruthy())
  expect(fetch.mock.calls[0]![0]).toContain('/api/identity/reset')
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({token,password:'Aa1!synthetic passphrase'})
})

it('opens a private link in the same tab after requesting recovery', async () => {
  const path = '/recuperar-clave?lang=es'
  const token = 'b'.repeat(43)
  const password = 'Aa1!synthetic replacement'
  history.replaceState({ idx: 1 }, '', path)
  const writes = vi.spyOn(window.Storage.prototype, 'setItem')
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { status: 202 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter><PasswordResetPage /></MemoryRouter>)

  fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'test@example.invalid' } })
  fireEvent.click(screen.getByRole('button', { name: /enviar enlace/i }))
  await screen.findByRole('heading', { name: 'Revisa tu correo' })

  window.location.hash = `reset=${token}`
  const input = await screen.findByLabelText('Nueva contraseña')
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(path)
  expect(fetch).toHaveBeenCalledTimes(1)
  fireEvent.change(input, { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Guardar la nueva contraseña' }))

  await screen.findByRole('heading', { name: 'Contraseña cambiada' })
  expect(fetch).toHaveBeenCalledTimes(2)
  const [url, request] = fetch.mock.calls[1]!
  expect(new URL(url, window.location.origin).pathname).toBe('/api/identity/reset')
  expect(request).toMatchObject({ method: 'POST', credentials: 'include' })
  expect(JSON.parse(request.body)).toEqual({ token, password })
  expect(writes).not.toHaveBeenCalled()
  const historyState = JSON.stringify(history.state ?? null)
  expect(historyState).not.toContain(token)
  expect(historyState).not.toContain(password)
})
