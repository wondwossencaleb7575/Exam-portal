# School ownership (Phase 1)

The portal belongs to the school. The school creates its own top administrator, the **owner**, and chooses its own password. Nobody else, including the developer, knows it. The developer has no standing access: a support account exists only when an owner grants one, for at most 7 days, read-only.

Phase 4 adds the full handover guide (moving accounts, rotating keys, the developer invite and removal checklist).

## 1. Roles

| Role | Can do |
|---|---|
| **Owner** (an administrator with owner status) | Everything an administrator can, **plus**: create, change, deactivate or delete administrators; change roles (teacher ↔ administrator); add or remove owners; grant and revoke support access. |
| **Administrator** | Manage teachers and students (create, edit, reset passwords, deactivate), exams, classes, settings and reports. **Cannot** touch administrator or support accounts. |
| **Teacher**, **Student** | Unchanged. |
| **Support** (temporary) | Read-only, time-limited, scoped. Never changes anything, never downloads files. Every request is logged. |

The **last active owner** can never be removed, deactivated or demoted. The database refuses it, whatever the application does. Add a second owner (for example the IT teacher) as a backup.

## 2. A new portal: the one-time setup

1. In the **school's** Vercel project → Settings → Environment Variables, add `SETUP_TOKEN`: a random value of at least 24 characters. Generate one:
   ```bash
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
2. Redeploy, open the portal and choose **Complete the one-time setup** (or go to `/#/setup`).
3. Enter the token, your name, a school email address and your own password. You are now the owner.
4. **Delete `SETUP_TOKEN`** from Vercel. Setup is locked for good: the database refuses to reopen it.

Wrong tokens are limited to 10 per network address per 10 minutes, and every attempt is in the audit log.

**What changed:** `ADMIN_EMAIL` and `ADMIN_PASSWORD` no longer create an account in production, and no password is ever printed to the logs. They still work for local development and the automated tests only. Remove them from Vercel.

## 3. An existing portal (like the current HUMS portal): claim ownership

After the migration, existing administrators stay administrators, but nobody is an owner yet. Until an owner exists, **nobody** can create or change administrator accounts.

1. Add `SETUP_TOKEN` in Vercel as above, and redeploy.
2. The school's top administrator signs in and opens `/#/setup` → **Claim ownership** → enters the token.
3. Delete `SETUP_TOKEN` from Vercel.

## 4. Support access

**Owner → System → Support access → Grant support access**: name, the person's **own** email, 1 to 7 days, what they may see, and a reason.

| Scope | Pages |
|---|---|
| *Technical (no student data)* | System health, exam list, years and subjects, settings |
| *Read-only, including names, results and the audit log* | The above, plus overview, users, exam details and the audit log |

- A temporary password is shown **once**. Give it privately. They must choose their own password, and in the default sign-in mode they also need a code emailed to their own address.
- Access **ends automatically**: every request is checked against the end time, sessions never outlive it, and housekeeping deactivates the account.
- **Revoke now** signs them out at once.
- **Activity** shows every page they opened, every refused request, their sign-ins, and the grant, expiry and revocation.
- Any administrator can see the list; only owners can grant or revoke.

## 5. Database

Migration `20261204000000_school_ownership.sql` is **additive**. It adds the support role, owner status, support end time, scope and grantor, and the setup lock, plus two guards: the last-owner guard and the setup lock. No table or column is dropped and no row is changed: nobody becomes an owner automatically. Apply it before deploying this code. The server refuses to start without it and says so.

## 6. How to check it yourself (on a test portal, never production)

1. Run `npm test` and `npm run test:e2e`. The relevant files are `tests/setup.test.js`, `tests/setup-claim.test.js`, `tests/support-access.test.js` and `tests/e2e/school-ownership.e2e.js`.
2. Manually, on a local or throw-away deployment:
   - set `SETUP_TOKEN`, open `/#/setup` and create the owner;
   - create a second administrator, sign in as them, and try to reset the owner's password: it's refused;
   - grant support access for 1 day and sign in as support in a private window: only 4 pages, and the banner shows the end time;
   - revoke it: the support window is signed out.
