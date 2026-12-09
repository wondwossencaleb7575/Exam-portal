const express = require('express');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const { wrap, fail, HttpError } = require('../lib/http');
const { audit } = require('../lib/audit');
const SET = require('../lib/settings');
const OTP = require('../lib/otp');
const SUP = require('../lib/support');
// What the browser needs about the signed-in account (the same fields as GET /api/auth/me): owner and support details included,
// so the menus and the support banner are right from the first screen after signing in.
const userOut = async u => { const x = await db.prepare('SELECT id,email,name,role,must_change,student_number,is_owner,support_until,support_scope FROM users WHERE id=?').get(u.id); return { ...x, must_change: !!x.must_change }; };
const r = express.Router();
// Wrong-password limits. Per ACCOUNT (default 8 per 10 minutes) is the real brute-force defence. Per network address is only a brake on one machine
// trying many accounts, and a whole school often shares ONE public address: a class typing its first temporary passwords can easily make 30 honest
// mistakes in 10 minutes, so the address limit is generous by default and tunable (LOGIN_MAX_FAILS_PER_IP / LOGIN_MAX_FAILS_PER_ACCOUNT).
const envInt = (name, def, lo, hi) => { const v = Number(process.env[name]); return process.env[name] !== undefined && process.env[name] !== '' && Number.isInteger(v) && v >= lo && v <= hi ? v : def; };
const maxFailsIp = () => envInt('LOGIN_MAX_FAILS_PER_IP', 150, 10, 5000), maxFailsAccount = () => envInt('LOGIN_MAX_FAILS_PER_ACCOUNT', 8, 3, 50);
// v4: the counters live in the DATABASE (login_failures), keyed by a secret-keyed hash (never a raw address or e-mail), so the limits hold
// across restarts and across the many short-lived processes of a serverless host. Window: 10 minutes.
const WINDOW = 600000, PW_CHANGE_MAX = 5;
const keyOf = (scope, v) => OTP.ipHashOf(scope + ':' + v);
const failsIn = async (scope, key) => (await db.prepare('SELECT COUNT(*) n FROM login_failures WHERE scope=? AND key_hash=? AND ts>?').get(scope, key, Date.now() - WINDOW)).n;
// Sign-in audit trail (SEC-07). Never a password, code or token; the address only as the same secret-keyed hash the limits use (shortened).
const ipTag = req => keyOf('ip', req.ip).slice(0, 16);
const miss = async (kIp, kEm) => { const now = Date.now(); await db.prepare("INSERT INTO login_failures(ts,scope,key_hash) VALUES(?,'ip',?),(?,'account',?)").run(now, kIp, now, kEm); };

r.post('/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  const kIp = keyOf('ip', req.ip), kEm = keyOf('account', email);
  if (await failsIn('ip', kIp) >= maxFailsIp() || await failsIn('account', kEm) >= maxFailsAccount()) throw new HttpError(429, 'Too many attempts. Please wait 10 minutes and try again.');
  const u = await db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const ok = await A.verifyPw(pw, u ? u.pw_hash : await A.DUMMY);
  if (!u || !ok) {
    await miss(kIp, kEm);
    // Failed sign-ins are audited only for EXISTING accounts (a mistyped address is not recorded), and the account lockout above caps how many.
    if (u) await audit({ id: u.id, email: u.email }, 'auth.login_failed', 'user', u.id, { ip: ipTag(req) });
    throw new HttpError(401, 'Wrong email or password.');
  }
  if (u.status !== 'active') throw new HttpError(403, 'This account is not active. Contact your teacher or administrator.');
  if (u.role === 'support' && SUP.expired(u)) throw new HttpError(403, 'Your support access has ended. Ask the school to grant it again if you still need it.', { code: 'support_expired' });
  await db.prepare("DELETE FROM login_failures WHERE scope='account' AND key_hash=?").run(kEm);
  // Password accepted. If this account must also prove control of its mailbox, STOP HERE: e-mail a code and hand the browser only the
  // restricted challenge cookie. No session exists until POST /api/auth/otp/verify succeeds, so no protected route can be reached.
  if (OTP.requiredFor(u)) {
    const c = await OTP.start(u, 'login', req.ip); // throws 429 / 503 (and leaves nothing behind) if a code cannot be sent
    res.setHeader('Set-Cookie', A.otpCookie(c.token, c.maxAgeSeconds, req));
    return res.json({ ok: true, otp_required: true, otp: c.info });
  }
  await db.prepare('UPDATE users SET last_login=? WHERE id=?').run(Date.now(), u.id);
  res.setHeader('Set-Cookie', A.sessionCookie(await A.createSession(u.id, { until: u.role === 'support' ? u.support_until : null }), req));
  await audit({ id: u.id, email: u.email }, 'auth.login', 'user', u.id, { method: 'password', ip: ipTag(req) });
  if (u.role === 'support') await audit({ id: u.id, email: u.email }, 'support.login', 'user', u.id, {});
  res.json({ ok: true, user: await userOut(u) });
}));

// ---- e-mail code (OTP) step. These routes take NO e-mail, user id or role from the request: the account is whatever the
// server-side challenge (found through the HttpOnly cookie) was created for after a correct password. ----
const bursts = new Map(); // cheap per-IP brake in front of the database-backed limits inside lib/otp.js
setInterval(() => { const n = Date.now(); for (const [k, v] of bursts) if (n - v.at > 600000) bursts.delete(k); }, 60000).unref();
const burstMax = () => { const v = Number(process.env.OTP_BURST_PER_IP_10MIN); return Number.isFinite(v) && v >= 20 ? Math.floor(v) : 600; };
r.use(['/otp', '/code'], (req, res, next) => {
  const k = 'otp:' + req.ip, now = Date.now(); let b = bursts.get(k);
  if (!b || now - b.at > 600000) { b = { n: 0, at: now }; bursts.set(k, b); }
  if (++b.n > burstMax()) return next(new HttpError(429, 'Too many requests. Please slow down and try again shortly.', { code: 'otp_rate_limited', retry_after: Math.max(1, Math.ceil((b.at + 600000 - now) / 1000)) }));
  next();
});
const sessionGone = (req, res, e) => { if (e?.extra?.code === 'otp_session_missing') res.append('Set-Cookie', A.clearOtpCookie(req)); return e; };
// ---- sign in with an e-mail code ONLY (no password): students by default (OTP_CODE_LOGIN_ROLES). The answer is the same for every
// well-formed address, registered or not, so this form cannot be used to find out who has an account. ----
r.post('/code/request', wrap(async (req, res) => {
  const c = await OTP.withFloor(() => OTP.requestCodeLogin(req.body?.email, req.ip));
  res.setHeader('Set-Cookie', A.otpCookie(c.token, c.maxAgeSeconds, req));
  res.json({ ok: true, otp_required: true, code_login: true, otp: c.info });
}));
r.get('/otp/status', wrap(async (req, res) => {
  const info = await OTP.status(A.cookieOf(req, 'otp_ch'), OTP.SIGN_IN);
  if (!info) { res.append('Set-Cookie', A.clearOtpCookie(req)); throw new HttpError(401, 'No verification is pending. Please sign in.', { code: 'otp_session_missing' }); }
  res.json({ ok: true, otp: info });
}));
r.post('/otp/verify', wrap(async (req, res) => {
  let out;
  try {
    out = await OTP.withFloor(() => OTP.verify(A.cookieOf(req, 'otp_ch'), req.body?.code, req.ip, {
      purpose: OTP.SIGN_IN,
      // Runs inside the same transaction that consumes the code: the code is spent if and only if the session exists.
      onSuccess: async user => {
        await db.prepare('UPDATE users SET last_login=? WHERE id=?').run(Date.now(), user.id);
        const x = await db.prepare('SELECT role,support_until FROM users WHERE id=?').get(user.id);
        if (x.role === 'support') { if (SUP.expired(x)) throw new HttpError(403, 'Your support access has ended.', { code: 'support_expired' }); await audit({ id: user.id, email: user.email }, 'support.login', 'user', user.id, { via: 'email_code' }); }
        await audit({ id: user.id, email: user.email }, 'auth.login', 'user', user.id, { method: 'password+email_code', ip: ipTag(req) });
        return await A.createSession(user.id, { until: x.role === 'support' ? x.support_until : null });
      }
    }));
  } catch (e) { throw sessionGone(req, res, e); }
  const u = out.user;
  res.setHeader('Set-Cookie', [A.sessionCookie(out.extra, req), A.clearOtpCookie(req)]);
  res.json({ ok: true, user: await userOut(u) });
}));
r.post('/otp/resend', wrap(async (req, res) => {
  try { res.json({ ok: true, otp: await OTP.withFloor(() => OTP.resend(A.cookieOf(req, 'otp_ch'), req.ip, OTP.SIGN_IN)) }); } catch (e) { throw sessionGone(req, res, e); }
}));
// "Back": abandon the pending code and return to the password step. Cancelling can never sign anyone in.
r.post('/otp/cancel', wrap(async (req, res) => { await OTP.cancel(A.cookieOf(req, 'otp_ch'), OTP.SIGN_IN); res.append('Set-Cookie', A.clearOtpCookie(req)); res.json({ ok: true }); }));
r.post('/logout', wrap(async (req, res) => {
  const t = A.cookieOf(req, 'sid');
  if (t) {
    const s = await db.prepare('DELETE FROM sessions WHERE token_hash=? RETURNING user_id').get(A.sha(t)); A.forgetSession(t);
    const who = s && await db.prepare('SELECT id,email FROM users WHERE id=?').get(s.user_id);
    if (who) await audit(who, 'auth.logout', 'user', who.id, {});
  }
  res.setHeader('Set-Cookie', A.clearCookie(req)); res.json({ ok: true });
}));
// Who am I? Signed out is a normal answer (user: null), not an error; only a real server fault (e.g. the database) is passed on as one.
const whoAmI = A.requireAuth({ allowMustChange: true });
r.get('/me', (req, res, next) => whoAmI(req, res, err => { if (err && !(err instanceof HttpError)) return next(err); req.anonymous = !!err; next(); }),
  wrap(async (req, res) => res.json({ user: req.anonymous ? null : { ...req.user, must_change: !!req.user.must_change }, settings: await SET.get(), code_login: OTP.codeLoginEnabled() })));
r.post('/change-password', A.requireAuth({ allowMustChange: true }), wrap(async (req, res) => {
  const u = await db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id), kPw = keyOf('pwchange', A.sha(req.sid)); // per SIGN-IN: a fresh sign-in (which needs the password) starts again
  // SEC-08: someone holding a stolen session must not be able to guess the current password here. After PW_CHANGE_MAX wrong tries in
  // 10 minutes this sign-in is ended; signing in again needs the password (and the email code where that applies).
  const lockOut = async () => {
    await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(A.sha(req.sid)); A.forgetSession(req.sid);
    res.setHeader('Set-Cookie', A.clearCookie(req)); await audit(req.user, 'auth.password_change_locked', 'user', u.id, { ip: ipTag(req) });
    throw new HttpError(401, 'Too many wrong current passwords. You have been signed out for safety. Sign in again to change your password.', { code: 'reauth' });
  };
  if (await failsIn('account', kPw) >= PW_CHANGE_MAX) await lockOut();
  if (!(await A.verifyPw(String(req.body.current || ''), u.pw_hash))) {
    await db.prepare("INSERT INTO login_failures(ts,scope,key_hash) VALUES(?,'account',?)").run(Date.now(), kPw);
    if (await failsIn('account', kPw) >= PW_CHANGE_MAX) await lockOut();
    throw new HttpError(403, 'Your current password is wrong.');
  }
  const next = String(req.body.next || ''), p = A.pwProblem(next); if (p) fail(p);
  if (next === req.body.current) fail('Choose a different password.');
  await db.prepare('UPDATE users SET pw_hash=?,must_change=0 WHERE id=?').run(await A.hashPw(next), u.id);
  await db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash!=?').run(u.id, A.sha(req.sid));
  await db.prepare("DELETE FROM login_failures WHERE scope='account' AND key_hash=?").run(kPw);
  await OTP.invalidateFor(u.id); // a code issued after the OLD password was entered must not outlive that password
  await audit(req.user, 'auth.password_change', 'user', u.id); res.json({ ok: true });
}));
module.exports = r;
