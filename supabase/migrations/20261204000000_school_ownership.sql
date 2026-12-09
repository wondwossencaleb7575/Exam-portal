-- =====================================================================================================================
-- Eagle Labs Exam Portal: school ownership (owner tier, one-time setup lock, time-limited support access)
--
-- ADDITIVE AND NON-DESTRUCTIVE. No table or column is dropped and no row is deleted or changed. Existing administrators stay
-- administrators; NONE becomes an owner automatically: the school claims ownership once, through the setup page and its own
-- SETUP_TOKEN (see docs/SCHOOL_OWNERSHIP.md). Older application versions keep working against a database with this migration.
--
--   users.is_owner        the school's top administrators. Only owners manage administrators, grant support access and transfer ownership.
--   users.role 'support'  a temporary, read-only support account (a developer or IT helper), with an end time and a scope.
--   school_settings.setup_completed_at   set once by the setup page; the setup page is closed for good afterwards.
-- Database rules (they hold whatever the application does):
--   * only an active administrator can be an owner; the LAST active owner can never be removed, demoted or deactivated;
--   * support fields exist only on support accounts, a support account always has an end time and a scope, and it can never be an owner;
--   * once setup is completed it cannot be undone.
-- =====================================================================================================================

-- 1. The role list gains 'support' (the existing CHECK is found by what it checks, not by an assumed name).
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'eagle.users'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%''teacher''%''student''%'
              and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table eagle.users drop constraint %I', c.conname);
  end loop;
end $$;
alter table eagle.users add constraint users_role_check check (role in ('admin', 'teacher', 'student', 'support'));

-- 2. Owner tier and support access.
alter table eagle.users add column is_owner smallint not null default 0 check (is_owner in (0,1));
alter table eagle.users add column support_until bigint;
alter table eagle.users add column support_scope text check (support_scope is null or support_scope in ('technical', 'read'));
alter table eagle.users add column support_granted_by bigint references eagle.users(id);
alter table eagle.users add constraint users_owner_is_admin check (is_owner = 0 or role = 'admin');
alter table eagle.users add constraint users_support_fields check (
  (role = 'support' and support_until is not null and support_scope is not null)
  or (role <> 'support' and support_until is null and support_scope is null and support_granted_by is null));
create index idx_users_support on eagle.users (support_until) where role = 'support';

-- 3. One-time setup lock.
alter table eagle.school_settings add column setup_completed_at bigint;
alter table eagle.school_settings add column setup_completed_by bigint references eagle.users(id);

-- 4. Guards.
create or replace function eagle.guard_owner() returns trigger language plpgsql as $$
begin
  if old.is_owner = 1 and old.status = 'active' and not (new.is_owner = 1 and new.status = 'active' and new.role = 'admin') then
    perform pg_advisory_xact_lock(727276);
    if not exists (select 1 from eagle.users where is_owner = 1 and status = 'active' and id <> old.id) then
      raise exception 'the last active owner cannot be removed' using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists users_owner_guard on eagle.users;
create trigger users_owner_guard before update on eagle.users for each row execute function eagle.guard_owner();

create or replace function eagle.guard_setup_lock() returns trigger language plpgsql as $$
begin
  if old.setup_completed_at is not null and new.setup_completed_at is distinct from old.setup_completed_at then
    raise exception 'setup is already completed' using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
drop trigger if exists school_settings_setup_lock on eagle.school_settings;
create trigger school_settings_setup_lock before update on eagle.school_settings for each row execute function eagle.guard_setup_lock();

-- 5. Self-check (same promises as the security migration; no new table, so privileges and RLS are unchanged).
do $$
declare bad text;
begin
  select string_agg(c.relname, ', ') into bad from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'eagle' and c.relkind = 'r' and not c.relrowsecurity;
  if bad is not null then raise exception 'Row Level Security is not enabled on: %', bad; end if;
  select string_agg(distinct table_name || ' -> ' || grantee, ', ') into bad from information_schema.role_table_grants
   where table_schema = 'eagle' and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC');
  if bad is not null then raise exception 'API roles still hold table privileges: %', bad; end if;
end $$;

insert into eagle.schema_migrations(version, name) values ('20261204000000', 'school_ownership') on conflict do nothing;
