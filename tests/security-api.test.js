'use strict';
// Security suite 3: API protections. CSRF (custom header + Origin, SEC-05), no CORS, request size limits, safe error responses,
// caching headers, the minimal public health answer (SEC-10) and rate limiting (SEC-02). The flood test runs LAST: it uses up this
// process's per-address allowance for a minute.
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('crypto');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { start } = require('../server');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const H = require('./helpers/client')(base), { client, ok, login } = H;
const raw = (u, o = {}) => fetch(base + u, o);
let W;

test('setup', async () => { W = await require('./helpers/world')(H, { ownerEmail: 'owner@sec.test.local', ownerPw: 'Owner-Pass-12345' }); });

test('CSRF: a state-changing request needs the custom header and, when an Origin is sent, our own origin; odd origins are a clean 403 (SEC-05)', async () => {
  const cookie = W.owner.cookie, post = (headers) => raw('/api/notifications/read-all', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: '{}' });
  assert.equal((await post({})).status, 403, 'no X-Requested-With');
  assert.equal((await post({ 'X-Requested-With': 'XMLHttpRequest' })).status, 403, 'a different header value');
  for (const Origin of ['https://evil.example', 'null', 'not a url', 'http://localhost.evil.example'])
    assert.equal((await post({ 'X-Requested-With': 'eagle', Origin })).status, 403, 'Origin: ' + Origin);
  assert.equal((await post({ 'X-Requested-With': 'eagle', Origin: base })).status, 200, 'our own origin');
  assert.equal((await post({ 'X-Requested-With': 'eagle' })).status, 200, 'no Origin (same-origin fetch from older browsers)');
  // no CORS: a foreign site's preflight gets no permission headers, so a browser will not even send the custom header cross-site
  const pre = await raw('/api/notifications/read-all', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-requested-with' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null); assert.equal(pre.headers.get('access-control-allow-headers'), null);
});

test('session cookie flags: HttpOnly, SameSite=Strict, Path=/, a bounded lifetime; the token is never stored in clear', async () => {
  const r = await raw('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle' }, body: JSON.stringify({ email: 't1@sec.test.local', password: 'Teacher-One-111' }) });
  const sc = r.headers.get('set-cookie'); assert.match(sc, /^sid=[A-Za-z0-9_-]{40,};/); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\//); assert.match(sc, /Max-Age=43200/);
  const tok = sc.split(';')[0].slice(4), { db } = require('../lib/db');
  assert.equal(await db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(tok), undefined, 'not stored as is');
  assert.ok(await db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(crypto.createHash('sha256').update(tok).digest('hex')), 'only its SHA-256');
});

test('request limits and error hygiene: oversized bodies, bad JSON, unknown routes and bad ids get short JSON errors; API answers are not cached', async () => {
  const big = await raw('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle' }, body: JSON.stringify({ email: 'x', password: 'y'.repeat(1_200_000) }) });
  assert.equal(big.status, 413); assert.deepEqual(await big.json(), { error: 'That request is too large.' });
  const bad = await raw('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle' }, body: '{"email":' });
  assert.equal(bad.status, 400); assert.deepEqual(await bad.json(), { error: 'Invalid request.' });
  const nf = await W.t1.get('/api/does-not-exist'); // (for non-teachers the catch-all results router refuses first: 403, also safe) assert.equal(nf.status, 404); assert.deepEqual(nf.data, { error: 'Not found' });
  for (const u of ['/api/exams/abc', '/api/exams/-1', '/api/exams/1e99', '/api/exams/9999999999999999999999']) assert.ok([400, 404].includes((await W.t1.get(u)).status), u);
  assert.equal(nf.headers.get('cache-control'), 'no-store'); assert.equal((await W.t1.get('/api/exams')).headers.get('cache-control'), 'no-store');
});

test('SEC-10: the public health check says only that the service is up; administrators see version and schema level', async () => {
  assert.deepEqual(await (await raw('/api/health')).json(), { ok: true });
  const h = ok(await W.owner.get('/api/admin/health')); assert.equal(h.version, require('../package.json').version); assert.match(String(h.latest_migration), /^\d{14}$/);
});

test('rate limiting: real signed-in sessions get their own allowance (a class behind one school address is not throttled)', async () => {
  const sessions = [];
  for (const s of ['s1', 's2', 's3']) sessions.push(W.stu[`${s}@sec.test.local`]);
  sessions.push(W.t1, W.t2, W.owner, W.a2);
  let limited = 0; for (let round = 0; round < 30; round++) for (const c of sessions) if ((await c.get('/api/auth/me')).status === 429) limited++;
  assert.equal(limited, 0, '210 requests from 7 signed-in sessions on one address within a minute');
});

test('SEC-02 (runs last): made-up session cookies do not escape the per-address limit; real sessions keep working meanwhile', async () => {
  let limited = 0;
  for (let i = 0; i < 160; i++) { const r = await raw('/api/settings', { headers: { cookie: 'sid=' + crypto.randomBytes(32).toString('base64url') } }); if (r.status === 429) limited++; }
  assert.ok(limited >= 30, `expected throttling of random-cookie requests, got ${limited} 429s of 160`);
  const r = await raw('/api/settings', { headers: { cookie: 'sid=' + crypto.randomBytes(32).toString('base64url') } }); assert.equal(r.status, 429);
  assert.match((await r.json()).error, /Too many requests/);
  ok(await W.owner.get('/api/auth/me')); // the administrator's real session is unaffected by the flood from the same address
  ok(await W.stu['s1@sec.test.local'].get('/api/student/exams'));
});
