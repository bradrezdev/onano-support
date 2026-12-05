-- Additive: lets an admin set another account's password from the API.
-- The API verifies `admin.changePassword` before calling; this entrypoint is
-- the only path `crm_auth_runtime` has to write credential hashes for
-- existing accounts. `operator_password` stays operator-only (CLI).
create function crm_identity.admin_set_password(p_id uuid, p_hash text) returns void
language plpgsql security definer set search_path='' as $$
begin
  update crm_identity.users u set password_hash=p_hash
    from crm_identity.active_profiles p where p.id=u.id and u.id=p_id;
  if not found then raise exception 'Ineligible account'; end if;
end $$;

grant execute on function crm_identity.admin_set_password(uuid,text) to crm_credential_writer;

