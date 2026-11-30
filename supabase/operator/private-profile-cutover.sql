-- MANUAL ONLY. Never run for a one-user pilot. Schedule a write freeze and
-- verify a backup/restore before executing. An exception rolls everything back.
begin;
set local lock_timeout='5s';
lock table public.profiles in access exclusive mode;
lock table crm_identity.users in share mode;
do $$
begin
  if not exists (select from pg_constraint where contype='f'
    and conrelid='public.profiles'::regclass and conname='profiles_id_fkey'
    and confrelid='auth.users'::regclass and conkey=array[(select attnum from pg_attribute where attrelid='public.profiles'::regclass and attname='id')]::smallint[])
    then raise exception 'Unexpected profile FK; inspect before cutover'; end if;
  if exists(select from public.profiles p left join crm_identity.users u using(id) where u.id is null)
    or exists(select from crm_identity.users u left join public.profiles p using(id) where p.id is null)
    then raise exception 'Enrollment does not cover exactly the retained profile UUIDs'; end if;
  if exists(select from public.profiles p join auth.users a on a.id=p.id join crm_identity.users u on u.id=p.id
    where lower(trim(a.email)) is distinct from lower(trim(u.email)))
    then raise exception 'Identity email mismatch'; end if;
end $$;
alter table public.profiles add constraint crm_profiles_identity_fk foreign key(id) references crm_identity.users(id) on delete restrict;
alter table public.profiles drop constraint profiles_id_fkey;
commit;
