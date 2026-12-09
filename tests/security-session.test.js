'use strict';
// Security suite 2: sessions and authentication. Idle timeout (SEC-04), absolute expiry, logout, password change, the change-password
// guessing limit (SEC-08) and the sign-in audit trail (SEC-07). Session times are moved with the privileged test connection, never by waiting.
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
delete process.env.SESSION_IDLE_MIN_STAFF; delete process.env.SESSION_IDLE_MIN_STUDENT; // the defaults are what is tested: 60 and 120 minutes
const { start } = require('../server');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const adminQuery = require('./helpers/admin-db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const H = require('./helpers/client')(base), { client, ok, login } = H;
const MIN = 60000;
const hashOf = c => A.sha(c.cookie.slice(4));
const setSeen = async (c, agoMs) => adminQuery('UPDATE sessions SET last_seen=$1 WHERE token_hash=$2', [agoMs == null ? null : Date.now() - agoMs, hashOf(c)]);
const seenOf = async c => (await adminQuery('SELECT last_seen FROM sessions WHERE token_hash=$1', [hashOf(c)])).rows[0]?.last_seen;
const audits = async (action, userId) => (await adminQuery('SELECT * FROM audit WHERE action=$1 AND resource_id=$2 ORDER BY id', [action, userId])).rows;
let W;

test('setup', async () => { W = await require('./helpers/world')(H, { ownerEmail: 'owner@sec.test.local', ownerPw: 'Owner-Pass-12345' }); });

test('defaults: 60 minutes for staff, 120 for students', () => { assert.equal(A.idleMinutes('admin'), 60); assert.equal(A.idleMinutes('teacher'), 60); assert.equal(A.idleMinutes('support'), 60); assert.equal(A.idleMinutes('student'), 120); });

test('SEC-04: a staff sign-in idle for more than 60 minutes is ended, says why, and is audited; 59 minutes is fine and counts as activity', async () => {
  const t = await login('t1@sec.test.local', 'Teacher-One-111'), id = W.ids['t1@sec.test.local'];
  assert.ok(Number(await seenOf(t)) > Date.now() - MIN, 'a new sign-in starts active');
  await setSeen(t, 59 * MIN); ok(await t.get('/api/exams')); assert.ok(Number(await seenOf(t)) > Date.now() - MIN, 'a real request refreshes it');
  await setSeen(t, 61 * MIN); const r = await t.get('/api/exams');
  assert.equal(r.status, 401); assert.equal(r.data.code, 'idle_timeout'); assert.match(r.data.error, /60 minutes/);
  assert.match(r.headers.get('set-cookie') || '', /^sid=;.*Max-Age=0/, 'the cookie is cleared');
  assert.equal(await seenOf(t), undefined, 'the session row is gone');
  assert.equal((await t.get('/api/exams')).status, 401, 'and stays gone');
  assert.equal((await audits('auth.idle_timeout', id)).length, 1);
});

test('SEC-04: students get 120 minutes, and are NEVER timed out while an exam is in progress', async () => {
  const s = await login('s2@sec.test.local', 'Student-Pass-123');
  await setSeen(s, 119 * MIN); ok(await s.get('/api/student/exams'));
  await setSeen(s, 121 * MIN); assert.equal((await s.get('/api/student/exams')).data.code, 'idle_timeout');
  const s1 = await login('s1@sec.test.local', 'Student-Pass-123'), att = ok(await s1.post(`/api/student/exams/${W.e1}/start`)).attempt.id;
  await setSeen(s1, 300 * MIN); ok(await s1.get(`/api/student/attempts/${att}`)); // 'mid-exam: still signed in after a long think'
  ok(await s1.post(`/api/student/attempts/${att}/submit`, {}));
  await setSeen(s1, 300 * MIN); assert.equal((await s1.get('/api/student/exams')).data.code, 'idle_timeout', 'after submitting, the normal limit applies again');
});

test('SEC-04: the page\'s background poll does not keep a sign-in alive; a sign-in from before this change counts as active now', async () => {
  const t = await login('t2@sec.test.local', 'Teacher-Two-222');
  await setSeen(t, 30 * MIN); const before = Number(await seenOf(t));
  ok(await t.get('/api/notifications/count', { 'X-Eagle-Background': '1' })); assert.equal(Number(await seenOf(t)), before, 'background poll: not activity');
  ok(await t.get('/api/notifications/count')); assert.ok(Number(await seenOf(t)) > before, 'a normal request is activity');
  await setSeen(t, null); ok(await t.get('/api/exams')); assert.ok(Number(await seenOf(t)) > Date.now() - MIN, 'NULL (older sign-in) is treated as now, not as expired');
});

test('absolute expiry: a session past its 12-hour end is refused whatever its activity', async () => {
  const t = await login('t2@sec.test.local', 'Teacher-Two-222');
  await adminQuery('UPDATE sessions SET expires=$1 WHERE token_hash=$2', [Date.now() - 1, hashOf(t)]);
  assert.equal((await t.get('/api/exams')).status, 401);
});

test('logout ends the session on the server (the old cookie is useless) and is audited; a password change ends every OTHER session', async () => {
  const id = W.ids['t2@sec.test.local'], a = await login('t2@sec.test.local', 'Teacher-Two-222'), b = await login('t2@sec.test.local', 'Teacher-Two-222');
  const old = a.cookie; ok(await a.post('/api/auth/logout')); const replay = client(); replay.cookie = old;
  assert.equal((await replay.get('/api/exams')).status, 401, 'a copied cookie stops working at logout');
  assert.ok((await audits('auth.logout', id)).length >= 1);
  const c = await login('t2@sec.test.local', 'Teacher-Two-222');
  ok(await b.post('/api/auth/change-password', { current: 'Teacher-Two-222', next: 'Teacher-Two-333' }));
  ok(await b.get('/api/exams')); // 'the session that changed it stays'
  assert.equal((await c.get('/api/exams')).status, 401, 'other sessions are signed out');
  ok(await b.post('/api/auth/change-password', { current: 'Teacher-Two-333', next: 'Teacher-Two-222' })); // restore for later tests
});

test('SEC-08: five wrong current passwords end the sign-in; signing in again (with the password) works normally', async () => {
  const t = await login('t1@sec.test.local', 'Teacher-One-111'), id = W.ids['t1@sec.test.local'];
  for (let i = 1; i <= 4; i++) assert.equal((await t.post('/api/auth/change-password', { current: 'Wrong-Guess-' + i, next: 'Whatever-123456' })).status, 403);
  const r = await t.post('/api/auth/change-password', { current: 'Wrong-Guess-5', next: 'Whatever-123456' });
  assert.equal(r.status, 401); assert.equal(r.data.code, 'reauth');
  assert.equal((await t.get('/api/exams')).status, 401, 'the guessing session is gone');
  assert.equal((await audits('auth.password_change_locked', id)).length, 1);
  const again = await login('t1@sec.test.local', 'Teacher-One-111');
  ok(await again.post('/api/auth/change-password', { current: 'Teacher-One-111', next: 'Teacher-One-222' })); // 'a fresh sign-in starts with a clean count'
  ok(await again.post('/api/auth/change-password', { current: 'Teacher-One-222', next: 'Teacher-One-111' }));
});

test('SEC-07: sign-ins, failed sign-ins of real accounts and sign-outs are audited, without passwords or raw addresses', async () => {
  const id = W.ids['s3@sec.test.local'], before = (await audits('auth.login', id)).length;
  const s = await login('s3@sec.test.local', 'Student-Pass-123');
  const rows = await audits('auth.login', id); assert.equal(rows.length, before + 1);
  const d = JSON.parse(rows.at(-1).detail); assert.equal(d.method, 'password'); assert.match(d.ip, /^[0-9a-f]{16}$/, 'a keyed hash, not the address');
  assert.equal((await client().post('/api/auth/login', { email: 's3@sec.test.local', password: 'Not-The-Password-1' })).status, 401);
  const f = await audits('auth.login_failed', id); assert.equal(f.length, 1); assert.equal(f[0].detail.includes('Not-The-Password'), false);
  assert.equal((await client().post('/api/auth/login', { email: 'nobody@sec.test.local', password: 'x' })).status, 401);
  assert.equal((await adminQuery("SELECT COUNT(*)::int n FROM audit WHERE detail LIKE '%nobody@%' OR actor_email LIKE 'nobody@%'")).rows[0].n, 0, 'unknown addresses are not recorded');
  ok(await s.post('/api/auth/logout')); assert.equal((await audits('auth.logout', id)).length, 1);
  const all = (await adminQuery("SELECT detail FROM audit WHERE action LIKE 'auth.%'")).rows.map(r => r.detail || '').join('\n');
  for (const secret of ['Student-Pass-123', 'Teacher-One-111', 'Owner-Pass-12345', '127.0.0.1', '::1']) assert.equal(all.includes(secret), false, 'no secret or raw address in the audit log: ' + secret);
});
