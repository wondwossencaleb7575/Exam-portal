# Incident Response Plan

A short, practical plan for a school-run deployment. **Rule zero: protect students' data and running exams first. Do not delete evidence, and do not paste secrets anywhere while handling an incident.**

## Roles
| Role | Who (fill in) | Does |
|---|---|---|
| Incident lead | School owner (portal owner account) | Decides, communicates, approves every change |
| Technical responder | School IT contact, or the developer *with temporary support access* | Investigates, applies fixes the lead approves |
| Communications | Head of school / exams officer | Tells staff, students and parents what they need to know |

## Severity
| Level | Examples | Response |
|---|---|---|
| **S1 Critical** | Exam papers or answer keys leaked before an exam; a database credential exposed; an attacker signed in as an admin or owner; student data published | Start within the hour. Consider pausing exams. |
| **S2 High** | One staff account taken over; grades changed without authorisation; repeated sign-in attacks locking out staff | Same day |
| **S3 Medium/Low** | A suspicious login pattern; a single student account misused; a vulnerability report with no sign of use | Within a week |

## 1. Detect
Sources:
- The admin **Audit log**: `auth.login_failed` bursts, `auth.password_change_locked`, `auth.login` at odd hours, `user.*`, `grade.*`, `support.*`, `setup.*`.
- **System** page: login failures in the last 24 hours, active sessions.
- Vercel logs (request ids, 4xx/5xx spikes).
- Reports from staff or students.
- Supabase usage graphs.

## 2. Contain (choose what fits; each step is reversible)
| Situation | Action in the portal | Outside the portal |
|---|---|---|
| A staff or student account taken over | Admin → user → **Deactivate** (ends all sessions immediately), or **Reset password** (ends sessions, issues a temporary password) | Ask the person to secure their email account too (the email code goes there) |
| An admin account taken over | The owner deactivates it. Only owners can act on admins. | — |
| Support access misused | Owner → **Support access** → Revoke (immediate). Review its activity log. | — |
| An exam paper or key leaked | Teacher: **Unpublish** (if not started) or **Cancel** the exam. Duplicate and rewrite it for a re-sit. | — |
| Everyone may be affected (a database credential or session theft) | — | Supabase: **reset the `eagle_app` database password**, update `DATABASE_URL` in Vercel, redeploy. Every connection made with the old password stops working. To sign everyone out, the technical responder runs `delete from eagle.sessions;` in the SQL editor (people just sign in again; no exam data is touched). |
| Gmail app password exposed | — | Revoke it in the Google account, create a new one, update `GMAIL_APP_PASSWORD`, redeploy |
| `OTP_SECRET` or `SETUP_TOKEN` exposed | — | Replace it in Vercel and redeploy. Pending codes just expire. A setup token is useless once setup is complete. |

**Do not** rotate or revoke production credentials automatically or from a chat session. The incident lead decides, and the responder acts in the dashboards. Never paste the old or new values into tickets or messages.

## 3. Investigate
- Export the audit log for the period (admin → Audit). The rows are append-only: the application cannot change or delete them.
- Note request ids from error messages (`error_id`) and match them in Vercel logs.
- Run admin → System → **Check database now** for integrity.
- Record a timeline: what happened, when, which accounts, what data. Keep it factual.

## 4. Recover
- Restore changed grades from `grade_history` (every change is kept with who and when).
- Restore data from a backup only as a last resort, into a **separate** database first (`npm run restore-test`, `docs/RECOVERY.md`), then decide.
- Reactivate accounts with new temporary passwords. Ask staff to sign in and change them.

## 5. Notify
- Students and parents: what happened, what data, what the school did, and what they should do. Follow the school's and Ethiopian data-protection obligations (the school's legal contact decides the wording and deadlines).
- Exam authorities, if an external exam is affected.

## 6. Learn
- Within two weeks: a short review of what worked, what didn't, and what changes. Add any new weakness to [VULNERABILITY_REGISTER.md](VULNERABILITY_REGISTER.md).

## Contact sheet (fill in, keep offline)
| | |
|---|---|
| Portal owner(s) | |
| School IT contact | |
| Developer / support | |
| Supabase project owner | |
| Vercel project owner | |
| Gmail sending account owner | |
