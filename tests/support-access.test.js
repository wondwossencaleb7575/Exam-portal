'use strict';
// School ownership, part 3: the owner tier and temporary support access (off by default, scoped, read-only, expiring, revocable, logged).
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@t.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const adminQuery = require('./helpers/admin-db');
const { start } = require('../server');
const { db } = require('../lib/db');
const SUP = require('../lib/support');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('sid=')) cookie = sc.split(';')[0];
    return { status: r.status, data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
  };
  return { get: u => call('GET', u), post: (u, b) => call('POST', u, b || {}), patch: (u, b) => call('PATCH', u, b), del: (u, b) => call('DELETE', u, b) };
}
const ok = (r, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.data).slice(0, 300)); return r.data; };
async function login(email, pw, next) { const c = client(); ok(await c.post('/api/auth/login', { email, password: pw })); if (next) ok(await c.post('/api/auth/change-password', { current: pw, next })); return c; }
const audit = async (action, actorId) => await db.prepare('SELECT * FROM audit WHERE action=? AND (?::bigint IS NULL OR actor_id=?) ORDER BY id').all(action, actorId ?? null, actorId ?? null);
const S = {};

test('owner tier: a non-owner administrator manages teachers and students but cannot touch administrators, roles or support access', async () => {
  for (let i = 0; i < 100 && !await db.prepare("SELECT 1 FROM users WHERE email='owner@t.local'").get(); i++) await new Promise(r => setTimeout(r, 30));
  const o = S.owner = await login('owner@t.local', 'Owner-Pass-12345');
  assert.equal(ok(await o.get('/api/auth/me')).user.is_owner, 1, 'the development bootstrap account is the owner');
  const b = ok(await o.post('/api/admin/users', { email: 'b@t.local', name: 'Admin B', role: 'admin' })); S.bId = b.id;
  const B = S.B = await login('b@t.local', b.temp_password, 'Admin-B-Pass-123');
  const ownerId = (await db.prepare("SELECT id FROM users WHERE email='owner@t.local'").get()).id; S.ownerId = ownerId;
  const t = ok(await B.post('/api/admin/users', { email: 't@t.local', name: 'Teacher T', role: 'teacher' })); S.tId = t.id;
  ok(await B.post(`/api/admin/users/${t.id}/reset-password`));                                                    // teachers and students: yes
  for (const [m, u, body] of [['post', '/api/admin/users', { email: 'c@t.local', name: 'C', role: 'admin' }], ['post', `/api/admin/users/${ownerId}/reset-password`], ['post', `/api/admin/users/${ownerId}/deactivate`],
    ['patch', `/api/admin/users/${ownerId}`, { email: 'hijack@t.local' }], ['post', `/api/admin/users/${t.id}/role`, { role: 'admin' }], ['post', `/api/admin/users/${b.id}/owner`, { owner: true }],
    ['post', '/api/admin/support', { name: 'Dev', email: 'dev@t.local', days: 1, scope: 'read', reason: 'help' }], ['del', `/api/admin/users/${ownerId}`, { confirm: 'DELETE' }]]) {
    const r = await B[m](u, body); assert.equal(r.status, 403, `${m} ${u} must be refused for a non-owner`); assert.equal(r.data.code, 'owner_only');
  }
  assert.equal((await db.prepare('SELECT email FROM users WHERE id=?').get(ownerId)).email, 'owner@t.local', 'the owner account is untouched');
  ok(await B.get('/api/admin/support'), 200); // but every administrator can SEE who has support access
});

test('owner tier: roles change only between teacher and administrator; owners can be added; the last owner can never be removed', async () => {
  const o = S.owner;
  ok(await o.post(`/api/admin/users/${S.tId}/role`, { role: 'admin' })); assert.equal((await db.prepare('SELECT role FROM users WHERE id=?').get(S.tId)).role, 'admin');
  ok(await o.post(`/api/admin/users/${S.tId}/role`, { role: 'teacher' }));
  const st = ok(await o.post('/api/admin/users', { email: 's@t.local', name: 'Student S', role: 'student' }));
  assert.equal((await o.post(`/api/admin/users/${st.id}/role`, { role: 'admin' })).status, 400, 'students are never converted');
  assert.equal((await o.post(`/api/admin/users/${S.ownerId}/role`, { role: 'teacher' })).status, 400, 'not your own role');
  assert.equal((await o.post(`/api/admin/users/${S.ownerId}/owner`, { owner: false })).status, 409, 'the last owner stays');
  await assert.rejects(adminQuery('UPDATE users SET is_owner=0 WHERE id=$1', [S.ownerId]), /last active owner/, 'enforced by the database too');
  ok(await o.post(`/api/admin/users/${S.bId}/owner`, { owner: true }));
  ok(await S.B.post('/api/admin/users', { email: 'c@t.local', name: 'Admin C', role: 'admin' }), 200); // B is an owner now
  ok(await o.post(`/api/admin/users/${S.bId}/owner`, { owner: false }));
  assert.ok((await audit('owner.add')).length && (await audit('user.role')).length);
});

test('support access is off by default; an owner grants it for 1 to 7 days with a scope and a reason', async () => {
  const o = S.owner;
  assert.equal((await db.prepare("SELECT COUNT(*)::int n FROM users WHERE role='support'").get()).n, 0, 'off by default');
  assert.equal((await o.post('/api/admin/support', { name: 'Dev', email: 'dev@t.local', days: 8, scope: 'technical', reason: 'help' })).status, 400);
  assert.equal((await o.post('/api/admin/support', { name: 'Dev', email: 'dev@t.local', days: 1, scope: 'everything', reason: 'help' })).status, 400);
  assert.equal((await o.post('/api/admin/support', { name: 'Dev', email: 'owner@t.local', days: 1, scope: 'technical', reason: 'help' })).status, 400, 'never on a school account');
  const g = ok(await o.post('/api/admin/support', { name: 'Dev Helper', email: 'dev@t.local', days: 1, scope: 'technical', reason: 'Investigate slow sign-in' }));
  assert.ok(g.until > Date.now() + 23 * 3600e3 && g.until <= Date.now() + 24 * 3600e3);
  S.dev = await login('dev@t.local', g.temp_password, 'Dev-Helper-Pass-1'); S.devId = g.id;
  const sess = await db.prepare('SELECT MAX(expires) e FROM sessions WHERE user_id=?').get(g.id);
  assert.ok(sess.e <= g.until, 'a support session never outlives the grant');
  assert.equal((await audit('support.grant'))[0].resource_id, g.id);
});

test('support is read-only and limited to its scope, never exports, and every request is logged', async () => {
  const d = S.dev;
  ok(await d.get('/api/admin/health')); ok(await d.get('/api/admin/exams')); ok(await d.get('/api/academics'));
  for (const u of ['/api/admin/users', '/api/admin/overview', '/api/admin/audit', '/api/admin/users/export.csv', '/api/exams', '/api/student/exams', '/api/questions', '/api/insights', '/api/search?q=ab', '/api/admin/support'])
    assert.equal((await d.get(u)).status, 403, 'technical scope must not reach ' + u);
  for (const [m, u, b] of [['post', '/api/admin/users', { email: 'z@t.local', name: 'Z', role: 'teacher' }], ['patch', '/api/admin/users/' + S.tId, { name: 'X' }], ['post', '/api/admin/support', {}], ['post', '/api/admin/exams', { owner_id: 1, title: 'x' }], ['post', '/api/classes', { name: 'x' }]])
    assert.equal((await d[m](u, b)).status, 403, 'support can never change anything: ' + m + ' ' + u);
  const req = await audit('support.request', S.devId), den = await audit('support.denied', S.devId);
  assert.ok(req.some(a => JSON.parse(a.detail).path === '/api/admin/health'));
  assert.ok(den.some(a => JSON.parse(a.detail).path === '/api/admin/users/export.csv') && den.some(a => JSON.parse(a.detail).method === 'PATCH'));
  // "read" scope (re-granted by the owner): accounts, results and the audit log, still read-only
  const g = ok(await S.owner.post('/api/admin/support', { name: 'Dev Helper', email: 'dev@t.local', days: 2, scope: 'read', reason: 'Check a result' }));
  const li = await client().post('/api/auth/login', { email: 'dev@t.local', password: g.temp_password });
  assert.equal(li.data.user.support_scope, 'read'); assert.equal(Number(li.data.user.support_until), g.until, 'the sign-in answer carries the scope and end time (menus and banner are right at once)');
  const r = S.dev = await login('dev@t.local', g.temp_password, 'Dev-Helper-Pass-2');
  ok(await r.get('/api/admin/users')); ok(await r.get('/api/admin/overview')); ok(await r.get('/api/admin/audit'));
  assert.equal((await r.get('/api/admin/users/export.csv')).status, 403); assert.equal((await r.post(`/api/admin/users/${S.tId}/reset-password`)).status, 403);
  assert.equal((await S.owner.post('/api/classes/999/members', { email: 'dev@t.local' })).status !== 200, true);
});

test('support access ends automatically: requests are refused, sessions deleted, sign-in refused, and housekeeping deactivates it', async () => {
  await adminQuery('UPDATE users SET support_until=$1 WHERE id=$2', [Date.now() - 1000, S.devId]);
  const r = await S.dev.get('/api/admin/health'); assert.equal(r.status, 401); assert.equal(r.data.code, 'support_expired');
  assert.equal((await db.prepare('SELECT COUNT(*)::int n FROM sessions WHERE user_id=?').get(S.devId)).n, 0, 'sessions removed at once');
  const l = await client().post('/api/auth/login', { email: 'dev@t.local', password: 'Dev-Helper-Pass-2' }); assert.equal(l.status, 403); assert.equal(l.data.code, 'support_expired');
  assert.equal(await SUP.expireDue(), 1); assert.equal((await db.prepare('SELECT status FROM users WHERE id=?').get(S.devId)).status, 'suspended');
  assert.ok((await audit('support.expired')).length >= 2);
});

test('support access can be revoked at once by an owner, and the owner can review the support activity', async () => {
  const g = ok(await S.owner.post('/api/admin/support', { name: 'Dev Helper', email: 'dev@t.local', days: 3, scope: 'technical', reason: 'Follow-up' }));
  const d = await login('dev@t.local', g.temp_password, 'Dev-Helper-Pass-3'); ok(await d.get('/api/admin/health'));
  assert.equal((await S.B.post(`/api/admin/support/${g.id}/revoke`)).status, 403, 'a non-owner cannot revoke');
  ok(await S.owner.post(`/api/admin/support/${g.id}/revoke`, { reason: 'Done' }));
  assert.equal((await d.get('/api/admin/health')).status, 401, 'signed out immediately');
  assert.equal((await client().post('/api/auth/login', { email: 'dev@t.local', password: 'Dev-Helper-Pass-3' })).status, 403);
  const act = ok(await S.owner.get(`/api/admin/support/${g.id}/activity?size=200`));
  for (const a of ['support.grant', 'support.login', 'support.request', 'support.denied', 'support.expired', 'support.revoke']) assert.ok(act.items.some(x => x.action === a), 'activity shows ' + a);
  const list = ok(await S.owner.get('/api/admin/support')); assert.equal(list.items[0].active, false);
});
