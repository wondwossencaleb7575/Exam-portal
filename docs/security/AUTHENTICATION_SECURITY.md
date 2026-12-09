# Authentication & Session Security

This describes how sign-in works on branch `school-owned` after the security audit. Code: `lib/auth.js`, `routes/auth.js`, `lib/otp.js`, `lib/setup.js`, `lib/support.js`.

## Sign-in
| Step | Control |
|---|---|
| Password | scrypt (N=16384, r=8, p=1, 16-byte salt, 64-byte hash), compared with `timingSafeEqual`. Unknown emails are checked against a dummy hash, so the response time and message ("Wrong email or password.") are the same whether or not the account exists. |
| Password policy | 10–128 characters, with letters and a digit, and not on the common-password list. Temporary passwords are random (12 characters, no look-alike characters) and must be changed at first sign-in (`must_change`). |
| Lockouts (in the database, shared by every server instance) | Per account: 8 failures per 10 minutes (`LOGIN_MAX_FAILS_PER_ACCOUNT`). Per IP: 150 per 10 minutes (`LOGIN_MAX_FAILS_PER_IP`, generous because a whole school often shares one address). Keys are HMACs with `OTP_SECRET`, never raw addresses or emails. |
| Email code (OTP) | For staff, by default (`OTP_LOGIN_MODE`). No session exists until the 6-digit code is verified. The challenge cookie `otp_ch` is path-scoped to `/api/auth`. Attempts, resends and sends per hour are limited in the database (`docs/EMAIL_OTP.md`). |
| Inactive accounts | Suspended, deactivated or deleted accounts cannot sign in. Their sessions are deleted when the status changes. |
| Support accounts | Refused after `support_until`. The session never outlives the grant. Every request is checked and audited (`lib/support.js`). |
| First owner | Created only on the one-time setup page with `SETUP_TOKEN` (≥24 characters; constant-time comparison; 10 tries per IP per 10 minutes). The setup lock is enforced by a database trigger. In production, no account is ever created from environment variables. |

## Sessions
| Property | Value |
|---|---|
| Token | 32 random bytes (base64url) in cookie `sid`. Only its **SHA-256** is stored (`eagle.sessions.token_hash`), so a database leak does not leak usable sessions. |
| Cookie | `HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`, plus `Secure` in production (unless `COOKIE_INSECURE` is set, which must never happen in production). |
| Absolute lifetime | 12 hours from sign-in. |
| **Idle timeout (new, SEC-04)** | 60 minutes for admins, teachers and support (`SESSION_IDLE_MIN_STAFF`). 120 minutes for students (`SESSION_IDLE_MIN_STUDENT`). Each can be set from 5 to 720 minutes. **A student with an exam in progress is never timed out.** The page's 60-second unread-count poll is marked `X-Eagle-Background: 1` and does not count as activity. `last_seen` is written at most once a minute. Sessions created before the migration (`last_seen` NULL) count as active, so deploying signs nobody out. The sign-in page then says *"You were signed out after 60 minutes without activity."* |
| Fixation | A new token is issued at every sign-in. A token is never accepted from a URL. |
| Ended by | Logout (deleted on the server, so a copied cookie stops working); idle or absolute expiry; password change (all *other* sessions); reset by an admin or teacher; suspension or deletion; role change; support revoke or expiry; five wrong current passwords (below). |

## Password change (SEC-08)
The current password is required. **Five wrong current passwords in 10 minutes end that sign-in** (`401 reauth`), so a stolen session cannot be used to guess the real password. The counter belongs to the sign-in, so the real owner signing in again starts from zero. The new password must differ from the old one. Every other session is ended, and pending email codes are invalidated.

## Audit trail (SEC-07)
`eagle.audit` is append-only for the application role. It now records:
- `auth.login` (method: `password` or `password+email_code`)
- `auth.login_failed` (**existing accounts only**; a mistyped address is not recorded; capped by the account lockout)
- `auth.logout`
- `auth.idle_timeout`
- `auth.password_change_locked`
- `auth.password_change`, plus the existing `support.*`, `setup.*`, user lifecycle and grading events

The address is recorded only as a 16-character keyed hash. Passwords, codes and tokens are never logged (tested in `tests/security-session.test.js`).

## Known limits (see VULNERABILITY_REGISTER.md)
- `OTP_SECRET` must be set in production (≥32 characters). Without it, each server instance uses its own random key, so lockout counters keyed by address don't line up across instances (SEC-15, NOT VERIFIED).
- There is no "forgot password" email flow by design. Resets go through an admin or teacher, who sees a one-time temporary password.
- There is no multi-factor authentication beyond the email code. Email-account security (Gmail 2FA) therefore matters for staff.
