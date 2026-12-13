# Deployment Security Checklist

For whoever deploys branch `school-owned` (school ownership + security audit) to production. **Nothing here has been done to production by this audit.** Every step needs the school's go-ahead. Never paste secret values into chat, tickets, screenshots or documents: check that each is *set*, not what it *is*.

## A. Before deploying: hosting settings (Vercel → Project → Settings → Environment Variables, Production)
| ✓ | Setting | Expected |
|---|---|---|
| ☐ | `NODE_ENV` | `production` |
| ☐ | `DATABASE_URL` | Set; uses the **`eagle_app`** role (the user part of the URL), not `postgres` |
| ☐ | `MIGRATION_DATABASE_URL` | **Not set** in hosting (only on the machine that runs migrations, and only while it runs them) |
| ☐ | `TRUST_PROXY` | `1`. Without it, every visitor shares Vercel's address, so per-address limits would lock out the whole school together. |
| ☐ | `OTP_SECRET` | Set, ≥32 random characters (so lockout counters and codes work across server instances) |
| ☐ | `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Set if `OTP_LOGIN_MODE` is `staff` or `all`. The app password belongs to a Gmail account with 2-Step Verification on. |
| ☐ | `SETUP_TOKEN` | Set **only** until the owner has claimed or created the owner account. Then remove it. |
| ☐ | `COOKIE_INSECURE` | **Not set** |
| ☐ | `ADMIN_EMAIL`, `ADMIN_PASSWORD` | **Not set** (ignored in production anyway; the setup page replaces them) |
| ☐ | `SESSION_IDLE_MIN_STAFF` / `SESSION_IDLE_MIN_STUDENT` | Optional. Defaults are 60 / 120 minutes. |

## B. Supabase dashboard (read-only checks)
| ✓ | Check |
|---|---|
| ☐ | API settings → *Exposed schemas* does **not** include `eagle` |
| ☐ | Database → Roles: `eagle_app` exists, is not a superuser, and has no BYPASSRLS |
| ☐ | Backups: daily backups on; point-in-time recovery if the plan allows. Note the retention period. |
| ☐ | Database password for `postgres` is strong and known only to the school's owner and IT contact. Network restrictions set if available. |

## C. Database migrations (in order, **before** the new code goes live)
Production currently has 4 migrations (v4). This branch needs two more, both **additive and non-destructive**:
1. `20261204000000_school_ownership.sql`: owner tier, setup lock, support accounts.
2. `20261209000000_security_hardening.sql`: `sessions.last_seen` for the idle timeout.

Either run `npm run migrate` from a trusted machine with `MIGRATION_DATABASE_URL` set (the privileged URL, then unset it), or paste each file into the Supabase SQL editor **in that order**, each wrapped in `BEGIN; … COMMIT;`. Afterwards, `select version from eagle.schema_migrations order by 1` should list **6** versions. Take a backup first (`npm run backup`, or confirm Supabase's latest backup).

The old code keeps working against the migrated database, so migrating first is safe. The new code against an un-migrated database answers 503 with a clear message, which is why the order matters.

## D. Deploy and verify (no exam in progress!)
| ✓ | Check |
|---|---|
| ☐ | Choose a time with **no exam running**. Students already signed in stay signed in (their sessions count as active). |
| ☐ | `GET /api/health` → `{"ok":true}` (no version shown publicly) |
| ☐ | Sign in as an administrator → **System** shows the expected version and latest migration `20261209000000` |
| ☐ | Response headers on `/` **and** on `/style.css` (served by Vercel's CDN from `vercel.json`): `Content-Security-Policy` starting `default-src 'none'` with `style-src 'self'` (no `unsafe-inline`), `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`, `X-Frame-Options: DENY` |
| ☐ | In the browser console (F12) on the sign-in page and each dashboard: **no** red “Content Security Policy” or “Cross-Origin-Embedder-Policy” messages; `crossOriginIsolated` typed in the console answers `true` |
| ☐ | **Do not** submit the domain to hstspreload.org as part of this deploy (see `HEADERS_HARDENING_REPORT.md` §HSTS) |
| ☐ | The session cookie has `Secure; HttpOnly; SameSite=Strict` (browser dev tools → Application → Cookies) |
| ☐ | Owner: complete or claim setup, then **remove `SETUP_TOKEN`** and redeploy |
| ☐ | A teacher opening a shared class sees **no Remove button** next to a co-teacher |
| ☐ | **Audit log** shows `auth.login` for your own sign-in |

## E. Rollback
- Code: redeploy the previous Vercel deployment (Deployments → ⋯ → Promote). The added columns and tables are ignored by older code, so **no database rollback is needed**, and none should be attempted (dropping columns loses data).
- If the idle timeout causes trouble, raise `SESSION_IDLE_MIN_*` (up to 720) rather than rolling back.

## F. After deploying
- Review the audit log weekly for `auth.login_failed` bursts, `auth.password_change_locked`, `support.*` and `setup.*`.
- Supabase and Vercel accounts: owner accounts with 2FA, and the fewest possible members.
- Keep dependencies patched. `npm audit` was clean on 2026-12-09.

## G. After the scan-remediation deploy (read-only checks)
Full context is in `SCAN_REMEDIATION_REPORT.md`. Run these from any computer; they only read public URLs.

- `curl -s -D - -o /dev/null https://exam-portal.buildwitheagle.com.et/sitemap.xml` → `404`, the **full** CSP (it includes `frame-ancestors 'none'`), and a `Not found` body.
- `curl -sI https://exam-portal.buildwitheagle.com.et/robots.txt` → `200`.
- `curl -sI https://exam-portal.buildwitheagle.com.et/style.css` → `access-control-allow-origin: https://exam-portal.buildwitheagle.com.et`. If it still says `*`, record it under SCAN-02; the residual risk is Low.
- `curl -sI https://exam-portal.buildwitheagle.com.et/` → `cache-control: no-cache`, `x-permitted-cross-domain-policies: none`, `x-xss-protection: 0`.
- Re-run the HostedScan bundle and compare it with the table in the report.

