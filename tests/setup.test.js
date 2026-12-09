'use strict';
// School ownership, part 1: a NEW portal in production mode. No administrator is created from hosting settings and no password is printed;
// the school creates its own owner on the one-time setup page with its own SETUP_TOKEN, and setup then locks for good.
const test = require('node:test'), assert = require('node:assert/strict');
const TOKEN = 'school-only-setup-token-0123456789abcdef';
for (const k of ['ADMIN_EMAIL', 'ADMIN_PASSWORD']) delete process.env[k];
Object.assign(process.env, { NODE_ENV: 'production', SETUP_TOKEN: TOKEN, OTP_LOGIN_MODE: 'off', TRUST_PROXY: '1' });
const printed = []; const log0 = console.log; console.log = (...a) => { printed.push(a.join(' ')); log0(...a); };
const adminQuery = require('./helpers/admin-db');
const { start } = require('../server');
const { db } = require('../lib/db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { console.log = log0; srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const call = async (method, url, body, ip = '198.51.100.1', cookie) => { const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', 'X-Forwarded-For': ip, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const OWNER = { name: 'Head Teacher', email: 'head@school.example', password: 'Owner-Pass-2026', password_again: 'Owner-Pass-2026' };

test('production start-up creates NO account and prints NO password', async () => {
  for (let i = 0; i < 40 && (await call('GET', '/api/settings')).status !== 200; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal((await db.prepare('SELECT COUNT(*)::int n FROM users').get()).n, 0);
  assert.ok(!printed.some(l => /password/i.test(l)), 'nothing about a password is ever printed: ' + printed.join(' | '));
  assert.deepEqual((await call('GET', '/api/setup/status')).data, { state: 'needs_owner', token_configured: true });
});

test('setup refuses a wrong or missing token and weak input, and limits wrong tokens per address', async () => {
  assert.equal((await call('POST', '/api/setup/owner', { ...OWNER, token: 'wrong-token-wrong-token-wrong' })).status, 403);
  assert.equal((await call('POST', '/api/setup/owner', { ...OWNER })).status, 403);
  assert.equal((await call('POST', '/api/setup/owner', { ...OWNER, token: TOKEN, password: 'short', password_again: 'short' })).status, 400);
  assert.equal((await call('POST', '/api/setup/owner', { ...OWNER, token: TOKEN, email: 'not-an-email' })).status, 400);
  for (let i = 0; i < 10; i++) await call('POST', '/api/setup/owner', { ...OWNER, token: 'guess-' + i + '-xxxxxxxxxxxxxxxxxxxxx' }, '203.0.113.9');
  assert.equal((await call('POST', '/api/setup/owner', { ...OWNER, token: TOKEN }, '203.0.113.9')).status, 429, 'a guessing address is stopped, even with the right token');
  assert.equal((await db.prepare('SELECT COUNT(*)::int n FROM users').get()).n, 0, 'nothing was created');
  assert.ok(await db.prepare("SELECT 1 FROM audit WHERE action='setup.token_wrong'").get());
});

test('the school creates its owner once; two people racing cannot both succeed; then setup is locked for good', async () => {
  const res = await Promise.all([call('POST', '/api/setup/owner', { ...OWNER, token: TOKEN }), call('POST', '/api/setup/owner', { ...OWNER, email: 'other@school.example', token: TOKEN }, '198.51.100.2')]);
  assert.deepEqual(res.map(r => r.status).sort(), [200, 409]);
  const owners = await db.prepare("SELECT email,role,is_owner,must_change FROM users").all();
  assert.equal(owners.length, 1); assert.equal(owners[0].role, 'admin'); assert.equal(owners[0].is_owner, 1); assert.equal(owners[0].must_change, 0, 'the school typed its own password: no temporary one');
  assert.equal((await call('GET', '/api/setup/status')).data.state, 'complete');
  assert.equal((await call('POST', '/api/setup/owner', { ...OWNER, email: 'late@school.example', token: TOKEN })).status, 409, 'setup is closed');
  await assert.rejects(adminQuery('UPDATE school_settings SET setup_completed_at=NULL WHERE id=1'), /setup is already completed/, 'the database itself refuses to reopen setup');
  const login = await call('POST', '/api/auth/login', { email: owners[0].email, password: OWNER.password }); assert.equal(login.status, 200); // whichever of the two racing requests won
  assert.equal((await call('GET', '/api/auth/me', null, undefined, login.cookie)).data.user.is_owner, 1);
  assert.ok(await db.prepare("SELECT 1 FROM audit WHERE action='setup.owner_created'").get());
});

test('the demo seed script refuses to run against a database that is not on this computer', () => {
  const r = require('child_process').spawnSync(process.execPath, [require('path').join(__dirname, '..', 'scripts', 'seed-demo.js')], { env: { ...process.env, NODE_ENV: '', DATABASE_URL: 'postgresql://eagle_app.x:pw@aws-0-eu.pooler.supabase.com:5432/postgres' }, encoding: 'utf8' });
  assert.equal(r.status, 2); assert.match(r.stderr, /Refusing to seed demo accounts/);
});
