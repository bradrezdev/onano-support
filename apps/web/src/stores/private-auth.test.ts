import { afterEach, expect, it, vi } from 'vitest'
afterEach(()=>{vi.resetModules();vi.unstubAllEnvs();vi.unstubAllGlobals()})
it('logs in, reloads profile and logs out with cookies',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(new Response(null,{status:204})).mockResolvedValueOnce(Response.json({data:{id:'test',email:'t@example.test',permissions:[],role:'soporte'}})).mockResolvedValueOnce(new Response(null,{status:204}))
  vi.stubGlobal('fetch',fetch)
  const {useAuthStore}=await import('./auth')
  await useAuthStore.getState().signIn('t@example.test','synthetic test password')
  expect(useAuthStore.getState().user?.id).toBe('test')
  expect(fetch.mock.calls[0]![0]).toContain('/api/identity/login')
  expect(fetch.mock.calls[1]![0]).toContain('/api/me')
  expect(fetch.mock.calls.every(c=>c[1].credentials==='include')).toBe(true)
  await useAuthStore.getState().signOut()
  expect(useAuthStore.getState().session).toBeNull()
})

it('coalesces simultaneous hydration without caching a session response', async () => {
  let finish!: (response: Response) => void
  const fetch = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve }))
  vi.stubGlobal('fetch', fetch)
  const { useAuthStore } = await import('./auth')
  const one = useAuthStore.getState().hydrate()
  const two = useAuthStore.getState().hydrate()
  expect(fetch).toHaveBeenCalledTimes(1)
  finish(Response.json({ data: { id: 'test', email: 't@example.test', permissions: [], role: 'soporte' } }))
  await Promise.all([one, two])
  expect(useAuthStore.getState().initialized).toBe(true)
  expect(useAuthStore.getState().user?.id).toBe('test')
})
