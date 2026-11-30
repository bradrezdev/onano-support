-- Positive grants AND separation. Do not test identity access as the owner.
SELECT pg_has_role('crm_auth_runtime','crm_credential_writer','USAGE')
   AND NOT pg_has_role('crm_auth_runtime','crm_enrollment_operator','MEMBER')
   AND pg_has_role('crm_auth_operator','crm_enrollment_operator','USAGE')
   AND NOT pg_has_role('crm_auth_operator','crm_credential_writer','MEMBER')
   AND has_function_privilege('crm_auth_operator','crm_identity.operator_password(uuid,text,text)','EXECUTE')
   AND NOT has_function_privilege('crm_auth_runtime','crm_identity.operator_password(uuid,text,text)','EXECUTE')
   AND NOT has_column_privilege('crm_auth_operator','crm_identity.users','password_hash','SELECT')
   AND NOT has_column_privilege('crm_auth_runtime','crm_identity.users','password_hash','UPDATE')
   AND NOT has_any_column_privilege('crm_auth_runtime','crm_identity.users','INSERT')
   AND NOT has_table_privilege('crm_auth_operator','crm_identity.sessions','INSERT')
   AND NOT EXISTS (
     SELECT FROM pg_proc f JOIN pg_namespace n ON n.oid=f.pronamespace
       WHERE n.nspname='public' AND f.prosecdef AND
         (has_function_privilege('crm_auth_runtime',f.oid,'EXECUTE') OR has_function_privilege('crm_auth_operator',f.oid,'EXECUTE'))
   )
   AND NOT EXISTS (
     SELECT FROM pg_roles WHERE rolname IN ('crm_auth_operator','crm_auth_runtime')
       AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
         OR has_schema_privilege(rolname,'public','CREATE') OR has_schema_privilege(rolname,'crm_identity','CREATE')
         OR pg_has_role(rolname,'postgres','MEMBER') OR pg_has_role(rolname,'service_role','MEMBER'))
   ) AND NOT EXISTS (
     SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated','authenticator','service_role')
       AND (has_schema_privilege(rolname,'crm_identity','USAGE')
         OR pg_has_role(rolname,'crm_credential_writer','MEMBER') OR pg_has_role(rolname,'crm_enrollment_operator','MEMBER'))
   ) AND NOT EXISTS (SELECT FROM pg_publication_tables WHERE schemaname='crm_identity')
   AND (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relnamespace='crm_identity'::regnamespace AND relkind='r');
