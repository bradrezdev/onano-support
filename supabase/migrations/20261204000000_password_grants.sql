revoke all on function crm_identity.admin_set_password(uuid,text) from public, anon, authenticated;
-- The runtime login inherits this capability. The login is provisioned
-- after migrations on a clean installation.
grant execute on function crm_identity.admin_set_password(uuid,text) to crm_credential_writer;
