# Database Security

Supabase Postgres, reached directly by the app with `pg`. Migrations: `supabase/migrations/` (6 files), applied by `npm run migrate` (`lib/migrate.js`) and recorded in `eagle.schema_migrations`.

## Four locks (migration `20261024100100_eagle_security.sql`)
1. **Private schema.** Everything lives in `eagle`, not `public`, and `eagle` must **not** be listed in Supabase → API settings → *Exposed schemas*. That keeps the auto-generated REST and GraphQL APIs blind to it. NOT VERIFIED in production (dashboard setting).
2. **No grants to API roles.** `revoke all` on the schema, tables, sequences and functions from `public`, `anon`, `authenticated` and `service_role`. Default privileges are revoked too, so future tables start locked.
3. **Row Level Security on every table**, with a single policy `eagle_app_only … to eagle_app using (true)`. Even if a grant were added by mistake, the API roles match no policy and see zero rows (tested by temporarily granting and checking).
4. **Least-privilege application role `eagle_app`.** It is not a superuser, has no BYPASSRLS, and cannot create roles, databases or tables. Each table grants only the verbs the app uses. Notably:
   - `audit` and `grade_history`: SELECT, INSERT only (**append-only**).
   - `users`, `attempts`, `answers`: no DELETE.
   - `sessions`: SELECT, INSERT, DELETE, plus **UPDATE of `last_seen` only** (new in `20261209000000_security_hardening.sql`).

## What RLS does *not* do here (SEC-11)
The policy is `using (true)` for the app role. **Per-user isolation (student vs. student, teacher vs. teacher) is enforced in the Express code**, by ownership conditions in every query, and covered by `tests/security-rbac.test.js`. RLS keeps the Supabase APIs out; it does not limit a leaked `eagle_app` credential. That makes the connection string the most sensitive secret in the system:
- Store it only in Vercel's encrypted environment variables (Production scope), never in the repository, chat, screenshots or logs.
- Use the `eagle_app` role in `DATABASE_URL`. The privileged `postgres` URL belongs only in `MIGRATION_DATABASE_URL` while migrating, and should then be removed from hosting.
- Rotate the `eagle_app` password if it may have been exposed (see [INCIDENT_RESPONSE_PLAN.md](INCIDENT_RESPONSE_PLAN.md)).

## Integrity enforced by the database itself (whatever the app does)
- Check constraints on roles, statuses, attempt states, exam settings and support fields.
- Triggers: `guard_owner` (the last active owner can't be removed or demoted), `guard_setup_lock` (setup can't be reopened), user lifecycle guards, and `otp_exempt` for students only.
- Unique constraints: one in-progress attempt per student per exam; attempt numbers.
- Foreign keys with explicit cascade rules.

## Migrations and data safety
- All migrations are **additive**. No migration drops a table or column or deletes rows. `20261209000000_security_hardening.sql` adds one nullable column and one column-level grant. It was dry-run on a copy of the previous schema with an existing session: the session kept working, and a second run was a no-op.
- The app refuses to start (503 with a clear message) on a database that lacks the newest migration it needs (`REQUIRED_MIGRATION` in `server.js`).
- Backups: Supabase daily backups (NOT VERIFIED: plan and PITR setting), plus `npm run backup` (checksummed JSON lines) and `npm run restore-test`. See `docs/RECOVERY.md`.
- Test and demo scripts refuse non-local databases.

## Tests
`tests/migrations-security.test.js` (locks 1–4, constraints, triggers) and `tests/security-rls.test.js` (the new column-level grant, API roles still blocked, RLS on every table, audit append-only).
