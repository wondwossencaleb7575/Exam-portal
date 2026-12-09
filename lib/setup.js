'use strict';
// One-time setup: the SCHOOL creates its own top administrator (an "owner") and types its own password. Nobody else ever knows it.
//
//  * Unlocked by SETUP_TOKEN, a long random value the school sets in ITS OWN hosting account (Vercel). Without it the page refuses,
//    so a stranger who finds a fresh deployment cannot claim it first.
//  * Two cases:  a new, empty portal  -> "create the owner account";
//                an existing portal that has administrators but no owner yet (for example after an upgrade) -> a signed-in
//                administrator "claims ownership" with the token.
//  * Locks for good after first use: school_settings.setup_completed_at is set in the same transaction, and a database trigger
//    (migration 20261204000000) refuses to clear or change it. The school should then delete SETUP_TOKEN from its hosting settings.
//  * Wrong tokens are limited per network address (database-backed, so it holds on serverless hosts), and every outcome is audited.
const crypto = require('crypto');
const { db, tx } = require('./db');
const A = require('./auth');
const { HttpError } = require('./http');
const { audit } = require('./audit');
const { EMAIL_RE, friendly } = require('./users');
const OTP = require('./otp');

const MIN_TOKEN = 24, MAX_TRIES = 10, WINDOW = 600000;
const configured = () => String(process.env.SETUP_TOKEN || '').length >= MIN_TOKEN;
const sha = v => crypto.createHash('sha256').update(String(v)).digest();

async function state() {
  const s = await db.prepare('SELECT setup_completed_at FROM school_settings WHERE id=1').get();
  if (s.setup_completed_at || await db.prepare("SELECT 1 FROM users WHERE is_owner=1 AND status='active' LIMIT 1").get()) return 'complete';
  return await db.prepare("SELECT 1 FROM users WHERE status<>'deleted' LIMIT 1").get() ? 'claim_owner' : 'needs_owner';
}
async function status() { return { state: await state(), token_configured: configured() }; }

async function checkToken(given, ip) {
  if (!configured()) throw new HttpError(503, 'Setup is not enabled. The school must add SETUP_TOKEN (at least 24 characters) in its hosting settings, then try again.', { code: 'setup_token_missing' });
  const key = OTP.ipHashOf('setup:' + ip), since = Date.now() - WINDOW;
  if ((await db.prepare("SELECT COUNT(*) n FROM login_failures WHERE scope='ip' AND key_hash=? AND ts>?").get(key, since)).n >= MAX_TRIES) throw new HttpError(429, 'Too many wrong setup tokens. Wait 10 minutes and try again.');
  if (!crypto.timingSafeEqual(sha(given), sha(process.env.SETUP_TOKEN))) { // equal-length digests: no length or timing leak
    await db.prepare("INSERT INTO login_failures(ts,scope,key_hash) VALUES(?,'ip',?)").run(Date.now(), key);
    await audit(null, 'setup.token_wrong', 'system', null, {});
    throw new HttpError(403, 'That setup token is not correct.', { code: 'setup_token_wrong' });
  }
}
// The setup row is locked FOR UPDATE, so two people pressing the button at the same moment cannot both succeed.
async function lockedState() { await db.prepare('SELECT 1 FROM school_settings WHERE id=1 FOR UPDATE').get(); return await state(); }

async function createOwner(b, ip) {
  await checkToken(b?.token, ip);
  const name = String(b?.name ?? '').trim(), email = String(b?.email ?? '').trim().toLowerCase(), pw = String(b?.password ?? '');
  if (!name || name.length > 80) throw new HttpError(400, 'Enter your full name (up to 80 characters).');
  if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, 'Enter a valid email address. Use a mailbox the school controls: sign-in codes are sent there.');
  const p = A.pwProblem(pw); if (p) throw new HttpError(400, p);
  if (b?.password_again !== undefined && b.password_again !== pw) throw new HttpError(400, 'The two passwords are different.');
  const hash = await A.hashPw(pw);
  return await tx(async () => {
    const st = await lockedState();
    if (st !== 'needs_owner') throw new HttpError(409, st === 'complete' ? 'Setup is already completed. Sign in instead.' : 'This portal already has accounts. Sign in as an administrator to claim ownership.', { code: 'setup_' + st });
    let id;
    try { id = (await db.prepare("INSERT INTO users(email,name,role,pw_hash,must_change,is_owner,created) VALUES(?,?,'admin',?,0,1,?) RETURNING id").run(email, name, hash, Date.now())).lastInsertRowid; }
    catch (e) { throw friendly(e); }
    await db.prepare('UPDATE school_settings SET setup_completed_at=?, setup_completed_by=? WHERE id=1').run(Date.now(), id);
    await audit({ id, email }, 'setup.owner_created', 'user', id, {});
    return { ok: true, email };
  });
}
async function claimOwner(user, token, ip) {
  if (!user || user.role !== 'admin') throw new HttpError(403, 'Only an administrator can claim ownership.');
  await checkToken(token, ip);
  return await tx(async () => {
    const st = await lockedState();
    if (st !== 'claim_owner') throw new HttpError(409, st === 'complete' ? 'Setup is already completed: this portal has an owner.' : 'Create the owner account instead.', { code: 'setup_' + st });
    await db.prepare('UPDATE users SET is_owner=1 WHERE id=? AND role=? AND status=?').run(user.id, 'admin', 'active');
    await db.prepare('UPDATE school_settings SET setup_completed_at=?, setup_completed_by=? WHERE id=1').run(Date.now(), user.id);
    await audit(user, 'setup.owner_claimed', 'user', user.id, {});
    return { ok: true };
  });
}
module.exports = { status, state, createOwner, claimOwner, configured, MIN_TOKEN };
