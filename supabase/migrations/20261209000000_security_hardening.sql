-- =====================================================================================================================
-- Eagle Labs Exam Portal: security hardening (idle sign-in timeout)
--
-- ADDITIVE AND NON-DESTRUCTIVE. One nullable column is added; no table, column or row is dropped, deleted or changed.
-- Existing sessions get last_seen = NULL, which the application treats as "active now", so applying this migration signs nobody out.
-- Older application versions ignore the column and keep working.
--
--   sessions.last_seen   when this sign-in last made a request (epoch ms), refreshed at most once a minute. A sign-in idle for longer
--                        than the limit (60 min staff/support, 120 min students, configurable; never during a running exam) is ended.
--                        See docs/security/AUTHENTICATION_SECURITY.md (finding SEC-04).
-- =====================================================================================================================

alter table eagle.sessions add column if not exists last_seen bigint;

-- The application role may refresh ONLY this column of a session (it could already insert and delete sessions, never update them).
grant update (last_seen) on eagle.sessions to eagle_app;

insert into eagle.schema_migrations(version, name) values ('20261209000000', 'security_hardening') on conflict do nothing;
