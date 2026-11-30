-- Cierre del camino de Supabase Auth y ajuste de privilegios para el pool de
-- identidad privada. Aditivo salvo por la retirada del trigger de signup.
--
-- 1) `revoke create on schema public from public`
--    El proyecto Supabase **alojado** concede CREATE sobre el esquema
--    `public` a PUBLIC; el stack local (Supabase CLI) no lo hace, así que la
--    diferencia entre destinos es real y no visible en el repo. El login
--    dedicado de runtime (`crm_auth_runtime`) debe poder SOLO leer y escribir
--    credenciales: sin este revoke hereda CREATE de PUBLIC y el propio pool
--    lo rechaza como inseguro (`Unsafe private identity login privileges`).
--    Es idempotente: en el stack local no cambia nada.
--
-- 2) `drop trigger on_auth_user_created` + `drop function public.handle_new_user`
--    Ese trigger y esa función los crea `20251018000000_consolidated_initial.sql`
--    para insertar el perfil cuando GoTrue crea una cuenta. Con
--    `profiles.id` referenciando `crm_identity.users(id)` el camino es
--    inválido: el CRM inscribe la cuenta y su perfil en UNA transacción con
--    `crm_identity.create_account`. Dejar el trigger haría fallar con un
--    error de FK cualquier alta que alguien hiciera por el camino de Auth.
--    Se retiran aquí porque el repo es la fuente de verdad del esquema.
revoke create on schema public from public;

drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();
