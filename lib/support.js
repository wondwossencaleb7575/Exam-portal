'use strict';
// Temporary support access (a developer or IT helper invited by the school).
//
// Rules, all enforced on the server for EVERY request (lib/auth.js calls check() before any route runs):
//   * off by default: support accounts exist only when an OWNER grants one, for 1 to 7 days;
//   * expires automatically: after support_until every request is refused, the account's sessions are deleted, and housekeeping
//     deactivates the account; signing in is refused too;
//   * revocable: an owner can end it at once (sessions deleted, account deactivated);
//   * least privilege: READ-ONLY (GET) and only the pages of the granted scope; never exports, never any change;
//   * fully logged: every request a support account makes is written to the append-only audit log, with method and path.
const { db } = require('./db');
const { audit } = require('./audit');

const MAX_DAYS = 7;
// Scopes. "technical": no student data at all. "read": also accounts, results and the audit log (the owner is warned when granting it).
const TECHNICAL = [/^\/api\/auth\/(me|logout|change-password)$/, /^\/api\/settings$/, /^\/api\/health$/, /^\/api\/admin\/health$/, /^\/api\/admin\/email-status$/,
  /^\/api\/admin\/exams$/, /^\/api\/academics$/, /^\/api\/notifications(\/count)?$/, /^\/api\/notifications\/[0-9]+\/read$/, /^\/api\/notifications\/read-all$/, /^\/api\/notifications\/announcements$/];
const READ = [...TECHNICAL, /^\/api\/admin\/overview$/, /^\/api\/admin\/users$/, /^\/api\/admin\/users\/[0-9]+$/, /^\/api\/admin\/exams\/[0-9]+$/, /^\/api\/admin\/audit$/];
const SCOPES = { technical: TECHNICAL, read: READ };
// The only non-GET requests a support account may make: sign out, choose its own password (required at first sign-in), mark its own notifications read.
const WRITE_OK = [/^\/api\/auth\/(logout|change-password)$/, /^\/api\/notifications\/[0-9]+\/read$/, /^\/api\/notifications\/read-all$/];
const SCOPE_LABEL = { technical: 'technical pages only (no student data)', read: 'read-only, including names, results and the audit log' };

const pathOf = req => String(req.originalUrl || req.url || '').split('?')[0];
function allowed(u, method, path) {
  if (/\.(csv|pdf)$/.test(path)) return false; // never any export
  const list = SCOPES[u.support_scope] || [];
  if (method === 'GET' || method === 'HEAD') return list.some(re => re.test(path));
  return WRITE_OK.some(re => re.test(path));
}
const expired = (u, now = Date.now()) => !(Number(u.support_until) > now);

// Called by requireAuth for a support account. Returns null when the request may continue, or { status, message } to refuse it.
async function check(u, req, now = Date.now()) {
  const method = req.method, path = pathOf(req);
  if (expired(u, now)) {
    await db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
    await audit(u, 'support.expired', 'user', u.id, { method, path });
    return { status: 401, message: 'Your support access has ended. Ask the school to grant it again if you still need it.', code: 'support_expired' };
  }
  const ok = allowed(u, method, path);
  await audit(u, ok ? 'support.request' : 'support.denied', 'user', u.id, { method, path });
  if (!ok) return { status: 403, message: `Support access is ${SCOPE_LABEL[u.support_scope] || 'read-only'}. This page or action is not included.`, code: 'support_denied' };
  return null;
}
// Housekeeping: deactivate support accounts whose time is up (also enforced per request by check()).
async function expireDue(now = Date.now()) {
  const due = await db.prepare("SELECT id FROM users WHERE role='support' AND status='active' AND support_until<=?").all(now);
  for (const r of due) {
    await db.prepare("UPDATE users SET status='suspended' WHERE id=? AND status='active'").run(r.id);
    await db.prepare('DELETE FROM sessions WHERE user_id=?').run(r.id);
    await audit(null, 'support.expired', 'user', r.id, { by: 'schedule' });
  }
  return due.length;
}
module.exports = { MAX_DAYS, SCOPES, SCOPE_LABEL, allowed, expired, check, expireDue };
