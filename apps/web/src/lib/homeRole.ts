/** The home layout follows the active role; permissions still gate each action. */
export function homeRole(profile: { role_key?: string | null; role?: string | null } | null | undefined) {
  const role = profile?.role_key ?? profile?.role
  if (role === 'admin' || role === 'supervisor' || role === 'soporte') return role
  return 'custom'
}
