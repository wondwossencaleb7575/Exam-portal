'use strict';
// School ownership, part 2: an EXISTING portal (administrators, no owner yet, for example after this upgrade). A signed-in administrator
// claims ownership with the school's SETUP_TOKEN. Until then, owner-only actions are refused for everybody.
const test = require('node:test'), assert = require('node:assert/strict');
const TOKEN = 'school-only-setup-token-claim-0123456789';
for (const k of ['ADMIN_EMAIL', 'ADMIN_PASSWORD']) delete process.env[k];
Object.assign(process.env, { SETUP_TOKEN: TOKEN, OTP_LOGIN_MODE: 'off' });
const adminQuery = require('./helpers/admin-db');
const A = require('../lib/auth');
let srv, base;
test.after(async () => { srv?.closeAllConnections(); srv?.close(); await require('../lib/db').close(); });
const call = async (method, url, body, cookie) => { const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json().catch(() => ({})), cookie: (r.headers.get('set-cookie') || '').split(';')[0] }; };
const login = async (email, password) => (await call('POST', '/api/auth/login', { email, password })).cookie;

test('existing administrators without an owner: owner-only actions are refused until the school claims ownership', async () => {
  const h = await A.hashPw('Admin-Pass-12345');
  for (const [e, role] of [['a1@school.example', 'admin'], ['a2@school.example', 'admin'], ['t1@school.example', 'teacher']]) await adminQuery("INSERT INTO eagle.users(email,name,role,pw_hash,created) VALUES($1,$2,$3,$4,1)", [e, e, role, h]);
  srv = require('../server').start(0); base = `http://localhost:${srv.address().port}`;
  for (let i = 0; i < 40 && (await call('GET', '/api/settings')).status !== 200; i++) await new Promise(r => setTimeout(r, 50));
  assert.equal((await call('GET', '/api/setup/status')).data.state, 'claim_owner');
  const a1 = await login('a1@school.example', 'Admin-Pass-12345'), t1 = await login('t1@school.example', 'Admin-Pass-12345');
  assert.equal((await call('POST', '/api/admin/users', { email: 'x@school.example', name: 'X', role: 'admin' }, a1)).status, 403, 'no owner yet: nobody may create administrators');
  assert.equal((await call('POST', '/api/setup/owner', { token: TOKEN, name: 'N', email: 'n@school.example', password: 'Owner-Pass-2026' })).status, 409, 'a portal with accounts cannot be "set up" from outside');
  assert.equal((await call('POST', '/api/setup/claim', { token: TOKEN })).status, 401, 'claiming needs a signed-in administrator');
  assert.equal((await call('POST', '/api/setup/claim', { token: TOKEN }, t1)).status, 403, 'a teacher cannot claim');
  assert.equal((await call('POST', '/api/setup/claim', { token: 'wrong-wrong-wrong-wrong-wrong' }, a1)).status, 403);
  assert.equal((await call('POST', '/api/setup/claim', { token: TOKEN }, a1)).status, 200);
  assert.equal((await call('GET', '/api/setup/status')).data.state, 'complete');
  const a2 = await login('a2@school.example', 'Admin-Pass-12345');
  assert.equal((await call('POST', '/api/setup/claim', { token: TOKEN }, a2)).status, 409, 'only the first claim counts');
  assert.equal((await call('POST', '/api/admin/users', { email: 'x@school.example', name: 'X', role: 'admin' }, a1)).status, 200, 'the owner can now create administrators');
  assert.equal((await call('POST', '/api/admin/users', { email: 'y@school.example', name: 'Y', role: 'admin' }, a2)).status, 403, 'a non-owner administrator still cannot');
});
