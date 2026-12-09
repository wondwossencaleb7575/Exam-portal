# Security Audit — Eagle Labs Exam Portal

| | |
|---|---|
| Branch audited | `school-owned` @ `caad94d` (local only; production runs `origin/main` @ `a877cee`, which lacks the school-ownership work) |
| Date | 2026-12-09 |
| Scope | Application code, migrations, hosting config files, dependencies, git history. **No production system was accessed.** |
| Method | Manual code review, scripted scans (SQL interpolation, template-HTML escaping, secrets in history), `npm audit`, the existing test suite, and throwaway local probes with fake accounts |
| Status | Phases 1–6 complete. Phase 4 approved by the school on 2026-12-09 ("go ahead as proposed"). All changes are **local** on `school-owned`: nothing pushed, deployed or run against production. |

> This audit does **not** claim the system is completely secure. It reports what was checked, what was found, and what could not be verified.

---

## Phase 1 — Repository discovery (initial technical assessment)

### Architecture
- **Runtime:** Node 22, Express 4.22. A single `server.js` exports the app (Vercel zero-config serverless) and also runs as a normal server (`node server.js`).
- **Database:** Supabase Postgres, reached **directly** with the `pg` driver over `DATABASE_URL`. There is no supabase-js and no service-role key in the app. All tables live in a private `eagle` schema that is not exposed through Supabase's REST or GraphQL APIs. The app connects as the least-privilege role `eagle_app`. Migrations live in `supabase/migrations/` and are tracked in `eagle.schema_migrations`.
- **Query layer:** `lib/db.js` has `db.prepare(sql).get/all/run(params)`. Placeholders (`?`, `?N`) become `$n` (`lib/sqlparams.js`). Transactions use AsyncLocalStorage plus savepoints.
- **Frontend:** a vanilla-JS single-page app (`public/*.js`, hash router) with no framework. All HTML is built from template strings through one `esc()` helper. KaTeX handles maths.
- **Auth:** email and password (scrypt). Staff get an email OTP second step (Gmail SMTP via nodemailer). Session tokens are random, sent in the `sid` cookie, and stored as sha256 in `eagle.sessions`.
- **Dependencies (direct, 5):** compression 1.8.2, express 4.22.3, katex 0.19.0, nodemailer 10.3.1, pg 8.23.1.

### Roles
`student`, `teacher` (with permission flags), `admin`, the owner tier (`admin` + `is_owner`) and `support` (temporary, read-only). See [ROLE_PERMISSION_MATRIX.md](ROLE_PERMISSION_MATRIX.md).

### Security controls already in place (verified in code and/or by existing tests)
| Control | Where |
|---|---|
| Parameterised SQL everywhere. Interpolations are only placeholder lists, fixed fragments, or allowlisted maps (`SORTS`, `AUDIENCE`, `COLUMN_OF`, fixed column names) | `lib/*.js`, `routes/*.js`, scan below |
| One HTML-escaping helper used consistently. Only static strings go through the `html:true` dialog. KaTeX runs with `trust:false` | `public/core.js` |
| CSP `default-src 'none'`, `script-src 'self'` and `style-src 'self'` (no inline script or style), `frame-ancestors 'none'`, nosniff, X-Frame-Options DENY, COOP, CORP, COEP `require-corp`, HSTS in production (2026-12-09 hardening, `HEADERS_HARDENING_REPORT.md`) | `lib/securityHeaders.js` → `server.js`, `vercel.json` |
| CSRF defence: custom `X-Requested-With: eagle` header plus Origin host check on every state change, and `SameSite=Strict` cookies. No CORS is enabled | `server.js`, `lib/auth.js` |
| Cookies `HttpOnly; SameSite=Strict; Secure` (production) | `lib/auth.js` |
| Session token stored hashed. A new token on every sign-in (no fixation). Other sessions end on password change, deactivation and role change | `lib/auth.js`, `routes/auth.js`, `lib/userLifecycle.js` |
| scrypt password hashes. A dummy hash for unknown emails (no timing or enumeration leak at login). Password policy of 10+ characters with letters and a digit | `lib/auth.js`, `routes/auth.js` |
| Database-backed lockouts per IP and per account (login), per account (exam access code), per IP (setup token), and OTP send/verify limits | `routes/auth.js`, `lib/otp.js`, `lib/setup.js`, `routes/student.js` |
| Ownership checks in SQL on every ID-taking route (others' rows → 404) | `own()`, `mine()`, `exam()`, `attempt()`, `myAttempt()`, `cls()`, `S.inScope()` |
| Owner tier and last-owner protection. The database enforces it too (trigger `guard_owner`) | `routes/admin.js`, migration `20261204000000` |
| Support access: GET-only allowlist, expiry on every request, every request audited, revocable | `lib/support.js` |
| One-time setup: `SETUP_TOKEN` (≥24 characters) compared with constant-time sha256, rate-limited, locked by a database trigger after use. No admin is created from env vars in production | `lib/setup.js`, `server.js` |
| Exam integrity: server-side clock and deadline, `FOR UPDATE` on submit, seq-guarded autosave, answer keys never sent before release plus close, session binding (`multi_session`, `session_rebind`, `ip_change`), optional `session_policy=block`, access codes | `routes/student.js`, `lib/exam.js`, `lib/answers.js`, `lib/policy.js` |
| Image upload: magic-byte sniffing, no SVG, 2 MB cap. Served only to the owner or to students who sat the exam | `routes/images.js` |
| CSV import/export: RFC 4180 parser, size and row caps, formula-injection prefixing on export | `lib/csv.js` |
| Errors: generic 500 message with a request id. Stack and details stay in server logs | `server.js` |
| Database lockdown: `revoke all` from `public`/`anon`/`authenticated`/`service_role`, explicit per-table grants to `eagle_app` (audit and `grade_history` are append-only), RLS on every table | migration `20261024100100_eagle_security.sql`, `tests/migrations-security.test.js` |
| Destructive scripts refuse non-local databases (`seed-demo`, test DB names checked by regex) | `scripts/*.js` |

### Scans run
| Scan | Result |
|---|---|
| `npm test` (local Postgres 16, disposable DB) | **217 / 217 pass** |
| `npm audit` | **0** known vulnerabilities |
| Secrets in git history (all 14 commits, patterns for keys, passwords, connection strings, JWTs) | No real secrets found. Only `.env.example` placeholders, localhost test URLs, and one fake hostname inside a test that proves errors don't leak connection strings. **No `.env` file was ever committed.** |
| SQL template interpolation scan (multi-line, `lib`/`routes`/`scripts`) | 102 interpolations, 51 distinct expressions. **All traced to constants, placeholder lists or allowlists. No request data reaches SQL text.** Restore (`lib/backup.js`) takes column names from the catalogue, never from the file, and is CLI-only. |
| Frontend template scan (`public/*.js`, 575 distinct `${…}` expressions) | Every user- or database-sourced string is passed through `esc()`. Unescaped values are numbers, ids, icons, or static strings. `importDialog` `help` and `confirmDlg(html:true)` receive only static text or already-escaped values. |

---

## Phase 2 — Audit findings (summary)

Full details are in [VULNERABILITY_REGISTER.md](VULNERABILITY_REGISTER.md).

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | — |
| High | 0 | — |
| Medium | 4 | SEC-01 co-teacher removal · SEC-02 limiter bypass with fake cookies · SEC-03 per-instance limits · SEC-04 no idle timeout |
| Low | 5 | SEC-05 `Origin:null` → 500 · SEC-06 non-ASCII access code → 500 · SEC-07 sign-ins not audited · SEC-08 change-password guessing · SEC-09 member-add enumeration |
| Informational | 5 | SEC-10 health shows version · SEC-11 RLS is not per-user · SEC-12 stale `.env.example` · SEC-13 client-side focus events · SEC-14 inline styles in CSP |
| Not verified | 1 | SEC-15 production settings |

### By requested category
1. **SQL injection:** none found (scan above).
2. **XSS:** none found. Escaping is consistent, the CSP blocks inline script, and KaTeX trust is off.
3. **Broken access control:** one Medium (SEC-01). Ownership checks are otherwise consistent, and tests cover isolation.
4. **Authentication and session:** SEC-04, SEC-07, SEC-08. Hashing, lockouts, OTP, cookie flags and fixation handling are sound.
5. **API security:** SEC-02, SEC-03, SEC-05, SEC-10. Body limits are set (1 MB; 4 MB for images). There is no mass-assignment pattern: fields are picked explicitly.
6. **Security misconfiguration:** SEC-12, SEC-14, SEC-15 (production config NOT VERIFIED).
7. **Exam integrity:** SEC-06, SEC-13. The server-side timer, submit locking and answer-key withholding are sound and tested.

### NOT VERIFIED (needs dashboard access or a live system — not attempted, by rule)
- Production environment variables (SEC-15 list), the Supabase exposed-schema setting, and which database role `DATABASE_URL` uses in production.
- Vercel instance concurrency (SEC-03).
- Whether production `OTP_SECRET` is set. Without it, every serverless instance uses its own random key, so IP-hash lockout counters don't line up across instances and pending codes may fail on another instance.
- Gmail account security (2FA, app-password scope) and the domain's SPF, DKIM and DMARC.
- Supabase backups and point-in-time recovery settings.
- Penetration testing of the deployed site (forbidden by the engagement rules: no tests against external systems).

---

## Phase 3 — Remediation plan (proposed, not yet applied)

All changes stay local on `school-owned`. Nothing is pushed, deployed or run against production. Every change ships with a test that fails before and passes after.

### Batch A — code only, no migration, non-breaking
| Finding | Change | Files | Test |
|---|---|---|---|
| SEC-01 | Non-admins may remove only `role='student'` members. Removing a teacher becomes admin-only (403 otherwise). Self-removal is blocked for teachers | `routes/classes.js` | `tests/security-rbac.test.js` |
| SEC-02 | Use a session bucket only for a cookie that resolves to a live session (cached lookup, or done after `requireAuth`). Otherwise use the IP bucket | `server.js` | `tests/security-api.test.js` (random cookies get 429s; classroom-behind-one-IP still works) |
| SEC-05 | Guard `new URL(origin)` → 403 | `server.js` | `tests/security-api.test.js` |
| SEC-06 | Compare sha256 digests of the normalised codes, and count every miss | `routes/student.js` | `tests/security-exam.test.js` |
| SEC-08 | Count wrong current passwords. After 5 in 10 minutes, end the session and require sign-in | `routes/auth.js` | `tests/security-auth.test.js` |
| SEC-10 | Public health returns `{ ok }`. The admin System page reads version and migrations from `/api/admin/health` (already admin-only). Docs that quote the old output are updated | `server.js`, `public/admin.js`, `tests/platform.test.js`, `docs/SUPABASE.md`, `docs/TEST_CHECKLIST.md` | updated platform test |
| SEC-12 | Correct the `.env.example` comments (no secret values involved) | `.env.example` | `npm run check` |

### Batch B — one additive migration (no data changed or deleted)
| Finding | Change | Migration |
|---|---|---|
| SEC-04 | Idle timeout. `sessions.last_seen bigint` (nullable; existing rows treated as "now", so nobody is signed out by the deploy). Refreshed at most once a minute. Proposed limits: **staff and support 60 min, students 120 min**, and an in-progress exam always counts as activity. Configurable with `SESSION_IDLE_MIN_STAFF` / `SESSION_IDLE_MIN_STUDENT` | `supabase/migrations/20261209000000_security_hardening.sql`: `ALTER TABLE eagle.sessions ADD COLUMN IF NOT EXISTS last_seen bigint;` plus a grant of `update(last_seen)` to `eagle_app` |
| SEC-07 | Audit `auth.login`, `auth.logout`, and `auth.login_failed` (known accounts only, capped). No passwords, codes or tokens are stored. Uses the existing `audit` table, so no schema change | — |

**Migration safety:** the migration is additive and idempotent, and is tested against a copy of the current schema. As with v4, it would be applied in Supabase **before** the code is deployed, and only with the school's approval. The new code requires the column. `REQUIRED_MIGRATION` moves forward, so a deployment without the migration answers 503 with a clear message, the same pattern as before, instead of failing in confusing ways.

### Batch C — tests and documentation (requested deliverables)
- **New tests:**
  - `tests/security-rbac.test.js`: walks the role matrix (auth required, role refusals, student/student and teacher/teacher isolation, admin vs owner restrictions, support refusals).
  - `tests/security-api.test.js`: CSRF header and origin, rate limits, body limits, error responses that leak nothing.
  - `tests/security-auth.test.js`: idle and absolute expiry, logout, password change ending other sessions, lockouts.
  - `tests/security-input.test.js`: SQL metacharacters in every search, sort and filter parameter, XSS payloads stored and returned as inert JSON, a static check that public templates use `esc()`.
  - `tests/security-exam.test.js`: deadline enforcement, answers after submit refused, no key before release, access-code limit, session binding.
  - The RLS and grant checks are extended in `tests/migrations-security.test.js`.
- **Docs in `docs/security/`:** DATABASE_SECURITY.md, AUTHENTICATION_SECURITY.md, API_SECURITY.md, SECURITY_TESTING.md, DEPLOYMENT_SECURITY_CHECKLIST.md, INCIDENT_RESPONSE_PLAN.md, and a final update of this report and the register.

### Not proposed (documented instead)
- SEC-03: per-instance limits. The security-relevant limits are already in the database. An optional Vercel firewall rule is described in the deployment checklist.
- SEC-09: member-add enumeration. This is the school's call (see the decisions below).
- SEC-11, SEC-13, SEC-14: accepted design limitations, documented.

### Decisions needed from the school before Phase 4
1. **SEC-01:** should teachers be able to remove *co-teachers* from a class? The proposal is admin-only.
2. **SEC-04:** idle limits of 60 minutes for staff and 120 minutes for students. Are those acceptable?
3. **SEC-09:** accept the risk, or narrow the lookup to student accounts?
4. Approve the additive migration (Batch B) being written and tested **locally**. Applying it to production is a separate, later approval.

---

## Phase 4 — Implementation (approved plan, applied locally)

Decisions, as approved:
- SEC-01: removing a teacher from a class is admin-only.
- SEC-04: idle limits of 60 minutes (staff) and 120 minutes (students), never during an exam.
- SEC-09: risk accepted.
- The additive migration was written and tested locally only.

| Finding | What changed | Where |
|---|---|---|
| SEC-01 | Non-admins can remove only student memberships (403 otherwise). The UI shows "Remove" for teacher rows only to administrators. | `routes/classes.js`, `public/teacher.js` |
| SEC-02 | A registry of sessions this process has seen resolve to an active account. The limiter gives a per-session bucket only to those; anything else counts per IP. | `lib/auth.js` (`isKnownSession`, `forgetSession`), `server.js` |
| SEC-04 | Idle timeout with `sessions.last_seen` (refreshed at most once a minute; background polls don't count; NULL = active). It ends the session, clears the cookie, audits `auth.idle_timeout` and returns `401 idle_timeout`. The sign-in page shows the reason. `REQUIRED_MIGRATION` → `20261209000000`. | `supabase/migrations/20261209000000_security_hardening.sql`, `lib/auth.js`, `server.js`, `public/core.js` |
| SEC-05 | Unparsable or `null` Origin → 403 | `server.js` |
| SEC-06 | The access code is compared as SHA-256 digests (input capped at 200 characters), so every wrong code is a counted 403 | `routes/student.js` |
| SEC-07 | `auth.login`, `auth.login_failed` (existing accounts only), `auth.logout` audited with a keyed address hash | `routes/auth.js` |
| SEC-08 | Five wrong current passwords per sign-in in 10 minutes end that sign-in (`401 reauth`, audited) | `routes/auth.js` |
| SEC-10 | Public health → `{ok:true}`. Version moved to `/api/admin/health`, and the System page reads it from there. | `server.js`, `routes/admin.js`, `public/admin.js`, `docs/SUPABASE.md`, `docs/TEST_CHECKLIST.md` |
| SEC-12 | `.env.example` comments corrected (comments only; no values). Documented `TRUST_PROXY` for Vercel, `SETUP_TOKEN` and the idle settings. | `.env.example` |
| (found while testing) | A 401 that already sent the person to sign-in no longer surfaces as an uncaught page error | `public/core.js` |

**Behaviour preserved:** the question bank, CSV import and export, grading, KaTeX, the eagle loading screen, exams, results and analytics all pass their existing tests unchanged. The only existing test edited is the health-check expectation in `tests/platform.test.js` (SEC-10).

## Phase 5 — Verification
| Check | Result |
|---|---|
| `npm test` | **258 / 258 pass** (217 before + 41 new security tests) |
| `npm run test:e2e` (Chromium) | **20 / 20 pass.** One earlier full run hit a 30-second timeout in `school-ownership.e2e.js` under load. It passed alone and on two later full runs (noted, not hidden). |
| `npm run check` | Passed |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Migration dry run on the previous schema with a live session | Session kept (`last_seen` NULL); a second run was a no-op; no rows changed |
| Each fixed finding | Reproduced before (probe or unit), passing after (named test). See [SECURITY_TESTING.md](SECURITY_TESTING.md). |

## Phase 6 — Final report

### Summary
No Critical or High issues were found. The four Medium issues are resolved:
- SEC-01, SEC-02 and SEC-04 are fixed and verified by tests.
- SEC-03 is mitigated by design: the security limits live in the database.

Four of the five Low issues are fixed and verified. SEC-09 is accepted. Informational items are fixed (SEC-10, SEC-12) or documented as accepted design (SEC-11, SEC-13, SEC-14).

**This does not mean the system is completely secure.** The production configuration (SEC-15) has **not been verified**. The most important items to confirm are `TRUST_PROXY=1`, `OTP_SECRET`, the `eagle_app` role in `DATABASE_URL`, `eagle` not being an exposed schema, and backups. See [DEPLOYMENT_SECURITY_CHECKLIST.md](DEPLOYMENT_SECURITY_CHECKLIST.md).

### Credentials
No credential was found in the repository or its git history. None was printed, copied or modified during this audit. No rotation is recommended on the evidence available. If a database URL, Gmail app password, `OTP_SECRET` or `SETUP_TOKEN` was ever shared outside Vercel (chat, screenshots, email), rotate it as described in [INCIDENT_RESPONSE_PLAN.md](INCIDENT_RESPONSE_PLAN.md). That is NOT VERIFIED from here.

### Migrations
| Migration | Type | Needed in production |
|---|---|---|
| `20261204000000_school_ownership.sql` | Additive (from the earlier school-ownership phase) | Yes, first |
| `20261209000000_security_hardening.sql` | Additive: one nullable column plus one column-level grant | Yes, second |

### Deployment guide (short)
1. Get the school's approval and pick a time with **no exam running**.
2. Check the Vercel and Supabase settings (checklist sections A and B).
3. Back up, then apply the two migrations in order. `eagle.schema_migrations` should then show 6 versions.
4. Push and deploy the branch (only when explicitly approved), and run the checks in section D.
5. Complete or claim setup, then remove `SETUP_TOKEN`.
6. Rollback = promote the previous Vercel deployment. No database rollback is needed.

### Residual risks and recommendations
1. Verify SEC-15 settings (an owner with dashboard access; values must not be shared).
2. Optional: a Vercel Firewall rate limit on `/api/auth/*` (SEC-03).
3. Gmail 2-Step Verification on the sending account. SPF, DKIM and DMARC for the school domain if email moves there.
4. Teach staff that focus and tab events are indicators, not proof (SEC-13). Use access codes and invigilation for high-stakes exams.
5. Re-run `npm audit` and the security suites before every release.
