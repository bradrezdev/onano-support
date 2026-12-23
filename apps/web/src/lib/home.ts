import { canWith } from '@/lib/permissions'
import type { Profile } from '@/stores/auth'

export const administrationPermissions = ['admin.viewAccounts', 'admin.manageRoles', 'admin.viewAudit', 'category.create', 'theme.create'] as const

/** Landing page follows the shipped role, but only with its actual permissions. */
export function homeKind(profile: Profile | null): 'pending' | 'supervision' | 'administration' | 'quick' {
  const role = profile?.role_key ?? profile?.role
  const admin = administrationPermissions.some(permission => canWith(profile, permission))
  const supervision = canWith(profile, 'conversation.reassign')
  if (role === 'admin' && admin) return 'administration'
  if (role === 'supervisor' && supervision) return 'supervision'
  if (canWith(profile, 'conversation.read')) return 'pending'
  if (admin) return 'administration'
  if (supervision) return 'supervision'
  return 'quick'
}
