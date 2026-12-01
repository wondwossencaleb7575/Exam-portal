# Upgrading to Eagle Labs Exam Portal v4.0.0

v4 is an upgrade of v3.0.0, not a rewrite: the stack is the same (Node 22.13+, Express, PostgreSQL on Supabase, no front-end build step), every v3 feature is kept, and the database change is **one additive migration**. What changed and why: [`V4_REPORT.md`](V4_REPORT.md).

**Nothing in this upgrade was pushed, deployed or run against your production database.** All of it was built and tested locally on throw-away PostgreSQL databases. The steps below are for you to run when you decide to.

## 1. Before you start
1. **Back up production first** (exactly as in `DEPLOYMENT.md`, section 1): note the newest Supabase backup, then on your own computer, with `.env` pointing at production:
   ```bash
   npm run backup
   ```
   ```bash
   npm run verify-backup backups/<the file it just wrote>
   ```
2. Copy the new and changed files from the ZIP into your project root (same folder structure), then:
   ```bash
   npm ci
   ```
   ```bash
   npm run check
   ```
   ```bash
   npm test
   ```
   `npm test` needs a **local throw-away** PostgreSQL (`TEST_DATABASE_URL`, see `SUPABASE.md`); the test helper refuses remote and Supabase hosts.

## 2. Apply the migration (production database), BEFORE deploying the code
```bash
npm run migrate
```
This uses `MIGRATION_DATABASE_URL` (the privileged `postgres` role) from your own computer. Never put that variable on Vercel. Use either this runner or `supabase db push`, never both.

`20261201000000_platform_v4.sql` is **additive**: it creates 4 tables (`academic_years`, `notifications`, `announcements`, `login_failures`) and adds nullable or defaulted columns. It drops nothing and deletes nothing. It creates an academic-year row for each distinct year text already used by classes or exams, and links existing classes to it (the original text column is kept unchanged). The v3 code keeps working against a migrated database, so migrating first is safe.

Check it in the Supabase SQL editor:
```sql
select version, name from eagle.schema_migrations order by version;  -- ends with 20261201000000 platform_v4
select count(*) from eagle.users;                                     -- same as before
select name, is_current from eagle.academic_years;                    -- your existing years, none current yet
```
The v4 server **refuses to start** (with a message naming this migration) if the database does not have it, so you cannot accidentally run new code on an old schema.

## 3. Environment variables (Vercel → Project → Settings → Environment Variables)
No variable was renamed or removed. Review these:

| Variable | Action |
|---|---|
| `OTP_SECRET` | **Set it (required on Vercel).** 32+ random characters (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Without it every serverless instance invents its own key, so an emailed sign-in code sent by one instance fails on another, and per-address limits do not add up. |
| `DB_POOL_MAX` | **Set to `3`** on Vercel. Each serverless instance has its own pool; the default of 10 per instance can exhaust the Supabase pooler under load. |
| `TRUST_PROXY` | Keep `1`. |
| `APP_BASE_URL` | `https://exam-portal.buildwitheagle.com.et` (used for the logo in emails). |
| `DATABASE_URL`, `ADMIN_*`, `GMAIL_*`, `OTP_*` | Unchanged. |

## 4. Deploy (Vercel)
v4 adds `vercel.json`:
* `buildCommand: npm run build` copies KaTeX (the maths renderer) into `public/katex`, so Vercel's CDN serves it as a static file.
* Security headers (Content-Security-Policy, HSTS, X-Frame-Options and others) for the static pages. On Vercel the HTML is served by the CDN, not by Express, so without this file the pages had **no CSP**. API responses keep the headers Express already sets.
* `index.html` is revalidated on every load (`no-cache`), so a deploy reaches everyone immediately.

Vercel detects the Express app in `server.js` as before. When you are ready, push to GitHub and let Vercel build, or deploy a **Preview** first and test there.

**Serverless notes (already handled in v4):** Vercel has no long-running timers, so v4 runs the housekeeping (auto-submitting expired attempts, removing expired sessions and codes) from incoming requests, and the results page finishes overdue attempts before listing them. Wrong-password counters now live in the database, so the limits hold across instances.

## 5. After deploying: 10-minute check
1. Sign in as an administrator → **Overview** shows your real numbers.
2. **Years & subjects** → create or confirm the current academic year → **Make current**.
3. **Settings** → fill in *Short name* (e.g. `HUMS`), *Product name*, *Footer note*, *Contact email*.
4. As a teacher: open an exam → **Preview as student**, and **Question bank → Export CSV**.
5. Publish a small test exam to a test class and sign in as a test student: the bell shows *New exam*. Take it, submit, mark it, release it: the student is notified and can download the result PDF.
6. Toggle dark mode from the profile menu, and open the site on a phone.

## 6. Rollback
* **Code:** redeploy the previous commit. v3 works against the migrated database (all new columns are optional).
* **Migration:** normally never needed. Only if you must, and before the new tables hold data you want, run as the privileged role:
  ```sql
  drop table eagle.notifications, eagle.announcements, eagle.login_failures;
  alter table eagle.classes drop column academic_year_id, drop column section;
  drop table eagle.academic_years;
  alter table eagle.subjects drop column code, drop column archived;
  alter table eagle.questions drop column category;
  alter table eagle.exams drop column blueprint, drop column session_policy, drop column access_code, drop column cancelled_at, drop column cancel_reason;
  alter table eagle.exam_questions drop column subject_id;
  alter table eagle.attempts drop column session_hash, drop column ip_hash;
  alter table eagle.users drop column permissions;
  alter table eagle.school_settings drop column short_name, drop column product_name, drop column contact_email, drop column address, drop column footer_note;
  delete from eagle.schema_migrations where version = '20261201000000';
  ```
