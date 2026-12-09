const crypto = require('crypto'), { promisify } = require('util');
const { db } = require('./db');
const { HttpError } = require('./http');
const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 12 * 3600e3;
const COOKIE_SECURE = process.env.NODE_ENV === 'production' && !process.env.COOKIE_INSECURE;

async function hashPw(pw) {
  const salt = crypto.randomBytes(16), h = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
async function verifyPw(pw, stored) {
  const [alg, s, h] = String(stored || '').split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(h, 'base64'), got = await scrypt(pw, Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
}
const DUMMY = hashPw('dummy-password-for-timing');
const COMMON = ['password123', '1234567890', 'qwertyuiop', 'password1234', 'letmein1234'];
function pwProblem(pw) {
  pw = String(pw || '');
  if (pw.length < 10) return 'Password must be at least 10 characters.';
  if (pw.length > 128) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password must contain letters and at least one number.';
  if (COMMON.includes(pw.toLowerCase())) return 'That password is too common.';
  return null;
}
function tempPassword() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let p; do { p = Array.from(crypto.randomBytes(12), b => A[b % A.length]).join(''); } while (pwProblem(p));
  return p;
}
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
async function createSession(userId, { until = null } = {}) {
  const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  // A support session never outlives the support grant.
  await db.prepare('INSERT INTO sessions(token_hash,user_id,created,expires,last_seen) VALUES(?,?,?,?,?)').run(sha(token), userId, now, until ? Math.min(now + SESSION_MS, Number(until)) : now + SESSION_MS, now);
  return token;
}
// Sessions this process has seen resolve to an active account (token hash -> time until which that is trusted). The API rate limiter
// (server.js) gives a per-session bucket ONLY to such a cookie; no cookie or a made-up one is counted per IP, so inventing cookies cannot
// escape the per-IP limit (SEC-02). Bounded in size; entries lapse after 10 minutes and are re-learnt on the next signed-in request.
const KNOWN_MS = 10 * 60e3, KNOWN_MAX = 20000, known = new Map();
function markKnown(h) { if (known.size >= KNOWN_MAX) known.delete(known.keys().next().value); known.set(h, Date.now() + KNOWN_MS); }
function isKnownSession(tok) { if (!tok) return false; const h = sha(tok), t = known.get(h); if (!t) return false; if (t < Date.now()) { known.delete(h); return false; } return true; }
const forgetSession = tok => { if (tok) known.delete(sha(tok)); };
// Expired sessions are already ignored when checked; this removes them so the table does not grow forever. Returns how many were deleted.
const sweepSessions = async (now = Date.now()) => (await db.prepare('DELETE FROM sessions WHERE expires<?').run(now)).changes;
const sessionCookie = (token, req) => `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${(COOKIE_SECURE || req?.secure) ? '; Secure' : ''}`;
const clearCookie = req => `sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${(COOKIE_SECURE || req?.secure) ? '; Secure' : ''}`;
// The e-mail-code challenge cookie. It is NOT a session: it only tells /api/auth/otp/* which pending code this browser may try.
// Path-scoped to /api/auth so it is never sent with exam or admin requests.
const otpCookie = (token, maxAge, req) => `otp_ch=${token}; HttpOnly; SameSite=Strict; Path=/api/auth; Max-Age=${maxAge}${(COOKIE_SECURE || req?.secure) ? '; Secure' : ''}`;
const clearOtpCookie = req => otpCookie('', 0, req);
const cookieOf = (req, n) => { for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (p.slice(0, i).trim() === n) return p.slice(i + 1).trim(); } };

// ---- Idle timeout (SEC-04). A sign-in that makes no request for longer than the limit is ended, so a computer left signed in (a staff
// room, a lab) does not stay usable for the rest of the 12-hour session. Limits in minutes: SESSION_IDLE_MIN_STAFF (default 60; admins,
// teachers, support) and SESSION_IDLE_MIN_STUDENT (default 120), each 5..720. A student with an exam IN PROGRESS is never timed out.
// Background requests (the page's unread-count poll, header X-Eagle-Background: 1) do not count as activity. last_seen is written at most
// once a minute per sign-in; NULL (a sign-in made before this feature) counts as "active now".
const idleEnv = (name, def) => { const v = Number(process.env[name]); return process.env[name] && Number.isInteger(v) && v >= 5 && v <= 720 ? v : def; };
const idleMinutes = role => role === 'student' ? idleEnv('SESSION_IDLE_MIN_STUDENT', 120) : idleEnv('SESSION_IDLE_MIN_STAFF', 60);
const TOUCH_MS = 60000;
async function idleCheck(u, tok, req, res) {
  const now = Date.now(), seen = u.last_seen == null ? null : Number(u.last_seen), mins = idleMinutes(u.role);
  if (seen != null && now - seen > mins * 60000 && !(u.role === 'student' && await db.prepare("SELECT 1 FROM attempts WHERE student_id=? AND status='in_progress' LIMIT 1").get(u.id))) {
    await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(tok)); forgetSession(tok);
    res.setHeader('Set-Cookie', clearCookie(req));
    await require('./audit').audit({ id: u.id, email: u.email }, 'auth.idle_timeout', 'user', u.id, { idle_minutes: Math.round((now - seen) / 60000), limit_minutes: mins });
    return new HttpError(401, `You were signed out after ${mins} minutes without activity. Please sign in again.`, { code: 'idle_timeout' });
  }
  if (seen == null || (now - seen > TOUCH_MS && req.headers['x-eagle-background'] !== '1')) await db.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=?').run(now, sha(tok));
  return null;
}

// Authentication + server-side authorisation. Every protected route goes through this.
function requireAuth({ roles, allowMustChange = false } = {}) {
  return async (req, res, next) => {
    // The lookup is inside try/catch because Express 4 does not catch a rejected promise from async middleware (a database outage must become a 500, not a hang).
    const tok = cookieOf(req, 'sid'); let u;
    try { u = tok && await db.prepare(`SELECT u.id,u.email,u.name,u.role,u.status,u.must_change,u.student_number,u.permissions,u.is_owner,u.support_until,u.support_scope,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?`).get(sha(tok), Date.now()); }
    catch (e) { return next(e); }
    if (!u || u.status !== 'active') return next(new HttpError(401, 'Please sign in.'));
    try { const idle = await idleCheck(u, tok, req, res); if (idle) return next(idle); } catch (e) { return next(e); }
    delete u.last_seen;
    // Support accounts (lib/support.js): time-limited, read-only, scoped, and every request is audited. Checked BEFORE anything else.
    if (u.role === 'support') {
      let refusal; try { refusal = await require('./support').check(u, req); } catch (e) { return next(e); }
      if (refusal) return next(new HttpError(refusal.status, refusal.message, { code: refusal.code }));
      if (u.must_change && !allowMustChange) return next(new HttpError(403, 'You must change your temporary password first.', { code: 'must_change' }));
      u.permissions = parsePerms('{}'); req.user = u; req.sid = tok; markKnown(sha(tok)); return next(); // the scope allowlist above replaces the role check
    }
    if (u.must_change && !allowMustChange) return next(new HttpError(403, 'You must change your temporary password first.', { code: 'must_change' }));
    if (roles && !roles.includes(u.role)) return next(new HttpError(403, 'You do not have permission to do that.'));
    u.permissions = parsePerms(u.permissions); req.user = u; req.sid = tok; markKnown(sha(tok)); next();
  };
}
// ---- Teacher permissions (v4). Stored per account as JSON; a missing key means ALLOWED, so every teacher keeps exactly what v3 allowed
// until an administrator switches something off. Administrators always have every permission; students have none of these.
const PERMS = { create_classes: 'Create classes', import_students: 'Import students into classes', export_data: 'Download CSV / PDF exports', create_exams: 'Create and publish exams' };
function parsePerms(v) { let o = {}; try { o = JSON.parse(v || '{}') || {}; } catch {} const out = {}; for (const k of Object.keys(PERMS)) out[k] = o[k] !== false; return out; }
const isOwner = u => !!u && u.role === 'admin' && u.status !== 'deleted' && Number(u.is_owner) === 1;
const can = (u, perm) => !!u && (u.role === 'admin' || (u.role === 'teacher' && (u.permissions ? u.permissions[perm] !== false : true)));
const requirePerm = perm => (req, res, next) => can(req.user, perm) ? next() : next(new HttpError(403, `Your account does not have permission to do that (${PERMS[perm]}). Ask an administrator.`));
module.exports = { idleMinutes, isKnownSession, forgetSession, isOwner, PERMS, parsePerms, can, requirePerm, hashPw, verifyPw, DUMMY, pwProblem, tempPassword, createSession, sweepSessions, sessionCookie, clearCookie, requireAuth, sha, cookieOf, otpCookie, clearOtpCookie };
