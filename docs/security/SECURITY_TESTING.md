# Security Testing

All security tests run **locally** against throw-away PostgreSQL databases (one per test file, created and dropped by `tests/helpers/setup-db.js`), using **fake accounts only** (`*.test.local`). They never contact production, Supabase, Vercel or Gmail. Email sending is not configured in tests.

## How to run
```bash
service postgresql start
```
```bash
export TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres
```
```bash
npm test
```
```bash
npm run test:e2e
```
```bash
npm run check
```
```bash
npm audit --omit=dev
```

## Suites added by the audit
| File | Covers | Tests |
|---|---|---|
| `tests/security-rbac.test.js` | Authentication enforcement (no or forged session → 401 on 29 endpoints), role refusals (student, teacher, admin outside their area), teacher isolation, student isolation, non-owner admin restrictions, no mass assignment, **SEC-01** | 7 |
| `tests/security-session.test.js` | **SEC-04** idle timeout (staff 60, students 120, never mid-exam, background poll not activity, legacy sessions), absolute expiry, logout invalidation, password change ending other sessions, **SEC-08**, **SEC-07** audit without secrets | 9 |
| `tests/security-api.test.js` | CSRF header and Origin rules, including `null` and garbage (**SEC-05**), no CORS, cookie flags, token hashed at rest, 413/400/404 JSON errors, `no-store`, **SEC-10**, per-session rate limits for a class behind one IP, **SEC-02** made-up cookies throttled | 7 |
| `tests/security-input.test.js` | SQL-injection probes on every search, filter and sort parameter; a static guard against request data in SQL text; stored XSS returned as inert JSON; the real `esc()`; a static guard against unescaped text in front-end templates; CSP and KaTeX `trust:false`; CSV formula injection; image upload sniffing and privacy | 7 |
| `tests/security-exam.test.js` | Eligibility (drafts, other classes), **SEC-06** access codes, no answer key or explanation before release, submit finality, the server-side deadline (late answers refused and auto-submit), single-sign-in `block` policy | 7 |
| `tests/security-rls.test.js` | The new migration, column-level grant on `sessions.last_seen`, API roles blocked, RLS on every table, policies only for `eagle_app`, audit append-only | 4 |
| `tests/e2e/security.e2e.js` (browser) | The idle sign-out message, the version on the System page, no "Remove" button for a co-teacher | 1 |

Existing suites that also carry security checks: `api.test.js`, `platform.test.js` (headers, CSRF, brute force, error hygiene, answer keys), `platform-v4.test.js` (isolation, access codes, multi-session), `hardening.test.js`, `otp.test.js`, `migrations-security.test.js`, `support-access.test.js`, `setup*.test.js`, `user-lifecycle.test.js`.

## Results (2026-12-09, branch `school-owned`, local Postgres 16)
| Run | Result |
|---|---|
| `npm test` | **258 / 258 pass** (217 before the audit + 41 new) |
| `npm run test:e2e` | **20 / 20 pass.** One earlier full run had a 30-second browser timeout in `school-ownership.e2e.js` while the machine was slow (103 s vs. 67 s). It passed alone and on two later full runs. Treated as a timing flake and noted here, not hidden. |
| `npm run check` | Passed: 107 files parse, 6 migrations registered, CSP-safe front end, no secrets |
| `npm audit --omit=dev` | 0 vulnerabilities |
| Migration dry run | `20261209000000` on a database at the previous migration with a live session: session kept, idempotent |

## Static scans used during the audit (repeatable)
- SQL interpolation scan over `lib/`, `routes/`, `scripts/`: every `${}` in a SQL template, multi-line. 102 found, all constants or allowlists. Now enforced by a test.
- Front-end template scan: 575 distinct `${}` expressions reviewed. Bare text fields are enforced by a test with a short reviewed list.
- Secrets in git history: `git log -p` searched for key, password, connection-string and JWT patterns. Only placeholders and test fixtures.

## What is NOT tested (and why)
- **The deployed site.** Engagement rule: no tests against external systems. Production settings are listed as NOT VERIFIED in the register (SEC-15).
- Real email (OTP) delivery and Gmail account security.
- Load and denial of service beyond the rate-limit checks.
- Browser-specific CSP behaviour outside Chromium.
- Supabase dashboard settings (exposed schemas, backups, network restrictions).
