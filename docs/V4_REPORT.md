# Eagle Labs Exam Portal v4.0.0: report

How to install it: [`UPGRADE_V4.md`](UPGRADE_V4.md). Everything below was built and tested **locally**, on throw-away PostgreSQL 16 databases with synthetic data. Nothing was pushed, deployed or run against production.

## 1. Audit of v3.0.0 (what I found first)
| Area | Finding |
|---|---|
| Architecture | Express API + vanilla-JS single-page front end (no build), PostgreSQL in a private `eagle` schema. The browser never talks to Supabase. Four database locks (unexposed schema, no API-role grants, RLS on every table, least-privilege `eagle_app`). Strong: server-side timing, grading and answer-key secrecy, row locks against double submits, append-only audit and grade history. |
| **Bug: test suite and `node server.js` broken** | The Vercel export added at the end of `server.js` replaced `module.exports = { app, start }` with the bare app, so `start` was undefined: **8 of 16 test files could not even load**, and in development the server called `listen` twice. Fixed (both shapes are exported). |
| **Bug: missing security headers on Vercel** | No `vercel.json`. On Vercel the HTML and JS are served by the CDN, so the Content-Security-Policy and the other headers set by Express never reached the pages. Fixed with `vercel.json`. |
| **Serverless gaps** | Auto-submission of expired attempts, session cleanup and code cleanup ran on `setInterval`, which does not run reliably on Vercel. Wrong-password limits lived in process memory (each instance counted separately). Without `OTP_SECRET`, each instance used its own key, so emailed codes could fail. Fixed (request-driven sweeps, database-backed limits); `OTP_SECRET` is now a documented requirement. |
| **Bug: question subject** | The question editor always saved new bank questions under the **first** subject; there was no subject choice. Fixed. |
| Flaky tests | Three timing races in the tests themselves (an `until()` helper that never awaited its condition, a race with the first-run admin bootstrap, concurrent role changes during parallel migrations). Fixed so the suite is deterministic (3 consecutive clean runs). |
| Missing product | No academic years or sections, notifications, announcements, admin exam oversight, admin overview, student analytics, bank export, categories, blueprints, integrity controls, PDF reports, dark mode, or app shell (sidebar, search, breadcrumbs). |

## 2. New features
**App shell and design system.** An original "Aerie" design system (`public/style.css`): tokens for light and **dark** themes (follows the device, or chosen in the profile menu), collapsible sidebar grouped by section, breadcrumbs, **command palette** (Ctrl/Cmd+K: pages plus role-scoped server search), **notification center** (bell with unread count), profile menu (theme, text size, password, sign out), skeleton loading, empty states, consistent icons, KPI tiles, SVG charts drawn only from real data, toasts, form validation, confirmation dialogs, an error boundary and a mobile drawer. System fonts only (fast on slow links, nothing downloaded).

**Administrator.** *Overview*: students, teachers, exams by status, average score and pass rate, monthly trend, subject and class performance, participation in recent exams, 14-day activity, grading backlog, plus a **PDF report**. *Exams*: every exam with filters; create a draft **for a teacher** (they are notified); edit the schedule or pass mark (drafts fully, published exams with the same limits teachers have); publish, close, reopen, **unpublish**, **cancel** (students notified, running attempts safely submitted), archive; read-only submissions with integrity flags. *Users*: sorting, CSV export, **profile page** (account, classes, results, owned exams, activity trail) and **teacher permissions** (create classes, import students, exports, create exams). *Years & subjects*: academic years (exactly one current; dates; archive), subjects with codes and archive. *Announcements* by audience. *System health*: API round-trip time, database latency, migrations, live sessions, failed sign-ins. *Settings*: short name, product name, contact email, address, footer: nothing school-specific is hard-coded.

**Teacher.** New dashboard (open, live, to mark, average; recent results chart; upcoming; grading queue; most-missed questions). **Grading queue** across all exams. **Question insights**: most missed, unusually high success (90%+), low discrimination (top-27% minus bottom-27%), struggling topics, class comparison and a per-student table, each with a minimum sample, plus a PDF. **Exam builder**: **blueprint** rows (subject, topic or difficulty with target %) compared with the paper on every save (±5 points); **access code**; **one-device policy**. Exam page: unpublish, cancel, PDF results report, insights link, blueprint status. Question bank: subject and **category** fields, subject and category filters, **CSV export in the import format** (round-trip tested), **archived view and restore**, usage count. CSV import gains a **column-mapping step** (your own headers matched to portal fields, aliases detected automatically, then the existing validation and preview). Classes: **sections** and **academic years**, editable. Attempt view: session timeline and **move to another device**.

**Student.** Dashboard with *available now*, *upcoming* and *completed*, notifications and exam rules. **Results** history. **Performance**: trend chart, subject and question-type breakdown, **strengths** and **areas to improve** (released results only). Exam instructions with access-code entry. Calmer exam player (progress count, legend, question-type label, clear handling when the exam is open on another device). **Result PDF** download.

**Integrity (no surveillance).** The server binds a running attempt to the sign-in session that started it. A second *live* session is recorded (`multi_session`) and, with the exam's one-device policy, refused; if the first session ended, the new one simply continues (`session_rebind`), so nobody is locked out by an expired sign-in. Network-address changes are recorded only. Teachers see an integrity indicator (context, never an accusation). No camera, microphone, screen capture or device permission is used (`Permissions-Policy` forbids them).

**Notifications** are created for: exam published, upcoming (within 48 hours, created on demand without a scheduler), cancelled or withdrawn, result released, exam assigned to a teacher, announcements.

## 3. Existing features preserved
All v3 API routes and behaviour are unchanged except the deliberate additions above: accounts, OTP email codes and code-only sign-in, temporary passwords, user lifecycle (deactivate, restore, delete), students directory, CSV imports and exports, enrollment, exam builder, preview, server-timed exams, autosave with stale detection, offline buffering, auto-submit, grading, finalize, release, withhold, accommodations, extensions, analytics, audit log, settings, backups and the eagle loading screen. The administrator's landing page moved from *Users* to the new *Overview* (Users is one click away).

## 4. Database
One migration, `supabase/migrations/20261201000000_platform_v4.sql`, additive only (details and rollback in `UPGRADE_V4.md`). New tables follow the same four locks and are covered by the existing security tests (RLS on every table, one policy for `eagle_app`, no API-role privileges). `lib/backup.js` now includes the new tables, and older exports (and the v2 SQLite import) still load: missing columns take their defaults instead of NULL.

## 5. Security improvements
* CSP and security headers now also apply to static pages on Vercel (`vercel.json`).
* Wrong-password limits in the database (keyed hashes, never addresses or e-mails), so they hold across serverless instances. Wrong access codes are limited per student and exam.
* Teacher permissions enforced on the server (`requirePerm`), not only hidden in the UI.
* Session hashes and network-address hashes never leave the server; access codes are never sent to students or shown on the admin view.
* Notification links are restricted to in-app routes by a database CHECK (no external URLs).
* PDF generation escapes every value; CSV exports keep the formula-injection guard.
* New endpoints are scoped server-side: teachers see only their own exams, questions, classes and students; students only their released results and their own notifications. Each scoping rule has a test.
* `npm run check` fails on inline handlers, `eval`, `new Function`, `document.write`, unregistered or destructive migrations and secrets in files.

## 6. Tests and checks run (all local)
| Command | Result |
|---|---|
| `npm test` (node:test, real PostgreSQL 16) | **205 / 205 pass**; 3 consecutive clean runs. Includes `tests/platform-v4.test.js` (13 new end-to-end API tests: academic structure, blueprint validation, access codes and their limit, multi-session flag/block/release/rebind, notifications privacy, grading queue, release notifications, student analytics, insights scoping and minimum sample, admin overview/oversight/cancel/unpublish, teacher permissions, bank export round-trip/archive/restore, announcements audience, search scoping, database login limiter, settings validation, PDFs). |
| `npm run test:e2e` (Playwright, Chromium) | **18 / 18 pass**: the 11 existing exam-player scenarios (offline, server errors, two tabs, forged clock, deadline auto-submit, keyboard, small phone) and 7 new UI scenarios (shell, palette, theme persistence, notification center, access code, blueprint editor, CSV column mapping, admin cancellation, phone layout). |
| `npm run check` | passes (90 JS files parse, 4 migrations registered, CSP-safe, no secrets). |
| `npm run build` | passes (KaTeX copied to `public/katex`). |
| Visual check | Every page of every role crawled at 1360 px and 390 px: no JavaScript errors, no failed API calls, no sideways scrolling; screenshots reviewed in light and dark. |
| PDFs | Opened with an independent parser (poppler `pdfinfo` and `pdftotext`) and rendered to images. |

## 7. Not done, or limited (honest list)
* **Not tested against your real Supabase project, Vercel or real email delivery.** The production site could not be reached from the build environment.
* **PDFs use the built-in PDF fonts (Latin only).** Amharic or other non-Latin names appear as `?` in PDFs; CSV exports and the browser's *Print → Save as PDF* keep every character. Embedding an Ethiopic font would add about 0.5–1 MB and was left for your decision.
* **Teacher permissions** cover four actions (classes, student imports, exports, creating and publishing exams). Finer roles (for example head of department) are not implemented.
* **Administrators do not write questions or mark** (deliberate separation of duties): they create drafts for a teacher and manage status and schedule.
* **Amharic interface translation** is not included (dates already support Amharic and the Ethiopian calendar).
* **Multi-school**: everything school-specific is in settings, but one deployment still serves one school (one database). Serving several schools from one deployment would need a tenant column, which is a larger change.
* The SVG charts are deliberately simple (line, bar, donut, horizontal bars); there is no interactive zooming.
