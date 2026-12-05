import { createSupabaseAdminClient } from '@/lib/supabase/admin'

/** Counts active accounts by their canonical role without exposing user records. */
export async function getStaffOverview() {
  const db = createSupabaseAdminClient()
  const countActive = async (role: 'supervisor' | 'soporte') => {
    const { count, error } = await db.from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('role_key', role)
      .is('suspended_at', null)
      .is('deleted_at', null)
    if (error) throw error
    return count ?? 0
  }
  const [supervisors, support] = await Promise.all([countActive('supervisor'), countActive('soporte')])
  return { supervisors, support }
}
