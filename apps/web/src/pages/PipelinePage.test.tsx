import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { DragEndEvent } from '@dnd-kit/core'
import type { ReactNode } from 'react'
import { ToastProvider } from '@/components/ui/Toast'
import PipelinePage from './PipelinePage'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))

vi.mock('@/stores/auth', () => ({
  useAuthStore: (selector: (state: { profile: { role: string; permissions: string[] } }) => unknown) =>
    selector({ profile: { role: 'supervisor', permissions: ['ticket.moveFlow'] } }),
}))

vi.mock('@/lib/api', () => ({
  api: { get, post },
}))

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@dnd-kit/core')>(),
  DndContext: ({ children, onDragEnd }: { children: ReactNode; onDragEnd: (event: DragEndEvent) => void }) => <div>
    <button type="button" onClick={() => onDragEnd({ active: { id: 'case-1' }, over: { id: 'project-1::review' } } as DragEndEvent)}>Soltar en Revisión</button>
    {children}
  </div>,
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
})

describe('PipelinePage — mover una incidencia', () => {
  it('restores the original stage and shows the save error after the board refreshes', async () => {
    get.mockImplementation((path: string) => Promise.resolve({
      data: path === '/api/themes'
        ? [{ id: 'project-1', name: 'Envíos', flows: [{ id: 'incoming', name: 'Ingreso' }, { id: 'review', name: 'Revisión' }] }]
        : [{ id: 'case-1', name: 'Caso de prueba', theme_id: 'project-1', flow_id: 'incoming' }],
    }))
    post.mockRejectedValueOnce(new Error('Save failed'))
    render(<MemoryRouter><ToastProvider><PipelinePage /></ToastProvider></MemoryRouter>)
    const originalLink = await screen.findByRole('link', { name: 'Caso de prueba' })
    expect(within(screen.getByRole('group', { name: 'Ingreso' })).getByRole('link', { name: 'Caso de prueba' })).toBe(originalLink)
    expect(screen.getByRole('button', { name: 'Mover Caso de prueba' }).closest('a')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Soltar en Revisión' }))
    expect(post).toHaveBeenCalledWith('/api/tickets/case-1/flow', { flow_id: 'review' })
    await waitFor(() => {
      expect(get).toHaveBeenCalledTimes(4)
      expect(within(screen.getByRole('group', { name: 'Ingreso' })).getByRole('link', { name: 'Caso de prueba' })).not.toBe(originalLink)
      expect(screen.getByRole('alert').textContent).toBe('No se pudo confirmar el movimiento de la incidencia.')
    })
  })
})
