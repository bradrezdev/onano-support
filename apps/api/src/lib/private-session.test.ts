import { afterEach, expect, it, vi } from 'vitest'
import { getCurrentUser } from './auth'
import { newToken, tokenDigest } from '@/services/private-auth/crypto'
const currentIdentity = vi.hoisted(() => vi.fn())
vi.mock('@/services/private-auth/repository',()=>({currentIdentity}))
const admin=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),auth:{getUser:vi.fn()}}))
vi.mock('./supabase/admin',()=>({createSupabaseAdminClient:()=>admin}))
afterEach(()=>{vi.unstubAllEnvs(); vi.resetAllMocks()})
it('never accepts a legacy bearer token',async()=>{
  vi.stubEnv('CRM_WEB_ORIGIN','https://crm.test')
  expect(await getCurrentUser(new Request('https://crm.test/api/me',{headers:{Authorization:'Bearer legacy'}}))).toBeNull()
  expect(admin.auth.getUser).not.toHaveBeenCalled()
})
it('reads the opaque cookie then still resolves CRM profile and permissions',async()=>{
  vi.stubEnv('CRM_WEB_ORIGIN','https://crm.test')
  const token=newToken();currentIdentity.mockResolvedValue({id:'u',email:'u@example.test'})
  const row={id:'u',role:'soporte',role_key:'custom',suspended_at:null,deleted_at:null}
  admin.from.mockReturnValue({select:()=>({eq:()=>({maybeSingle:()=>({data:row})})})})
  admin.rpc.mockResolvedValue({data:['ticket.read']})
  const req=new Request('https://crm.test/api/me',{headers:{Cookie:'__Host-crm-session='+token}})
  expect(await getCurrentUser(req)).toMatchObject({id:'u',role_key:'custom',permissions:['ticket.read']})
  expect(currentIdentity).toHaveBeenCalledWith(tokenDigest(token))
})
