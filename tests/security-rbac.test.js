'use strict';
// Security suite 1: authentication enforcement, role-based access control, student and teacher isolation, administrator restrictions.
// Walks docs/security/ROLE_PERMISSION_MATRIX.md through the real HTTP API against a throw-away database with fake accounts only.
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { start } = require('../server');
const { db } = require('../lib/db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const H = require('./helpers/client')(base), { client, ok } = H;
let W;

test('setup: a fake school with two teachers, two classes, three students and one published exam per teacher', async () => {
  W = await require('./helpers/world')(H, { ownerEmail: 'owner@sec.test.local', ownerPw: 'Owner-Pass-12345' });
  W.att1 = ok(await W.stu['s1@sec.test.local'].post(`/api/student/exams/${W.e1}/start`)).attempt.id;
  ok(await W.stu['s1@sec.test.local'].put(`/api/student/attempts/${W.att1}/answers`, { items: [] }));
});

test('authentication is enforced: every protected endpoint refuses a request with no session, or with a made-up one', async () => {
  const anon = client(), fake = client(); fake.cookie = 'sid=' + 'A'.repeat(43);
  const GETS = ['/api/admin/users', '/api/admin/audit', '/api/admin/health', '/api/admin/overview', '/api/admin/support', '/api/classes', '/api/students', '/api/questions', '/api/exams',
    `/api/exams/${W.e1}`, `/api/exams/${W.e1}/results`, `/api/attempts/${W.att1}`, '/api/student/exams', `/api/student/attempts/${W.att1}`, '/api/notifications', '/api/notifications/count',
    '/api/search?q=sec', '/api/insights', '/api/dashboard', '/api/academics', '/api/images/1', '/api/admin/users/export.csv', `/api/exams/${W.e1}/export.csv`];
  for (const c of [anon, fake]) for (const u of GETS) assert.equal((await c.get(u)).status, 401, `GET ${u} without a valid session`);
  for (const [m, u] of [['post', '/api/exams'], ['post', '/api/classes'], ['post', '/api/admin/users'], ['put', `/api/student/attempts/${W.att1}/answers`], ['post', `/api/student/attempts/${W.att1}/submit`], ['post', '/api/notifications/announcements']])
    assert.equal((await anon[m](u, {})).status, 401, `${m.toUpperCase()} ${u} without a session`);
  // /me answers "signed out" rather than an error, and leaks nothing
  assert.equal(ok(await anon.get('/api/auth/me')).user, null);
});

test('roles are enforced on the server: students, teachers and administrators are refused outside their area', async () => {
  const s = W.stu['s1@sec.test.local'];
  for (const u of ['/api/admin/users', '/api/admin/audit', '/api/exams', '/api/questions', '/api/students', '/api/dashboard', '/api/insights', '/api/academics', `/api/exams/${W.e1}/results`])
    assert.equal((await s.get(u)).status, 403, `student GET ${u}`);
  assert.equal((await s.post('/api/exams', { title: 'x' })).status, 403); assert.equal((await s.post('/api/classes', { name: 'x' })).status, 403);
  assert.equal((await s.post('/api/notifications/announcements', { title: 'x', body: 'y', audience: 'all' })).status, 403);
  for (const u of ['/api/admin/users', '/api/admin/audit', '/api/admin/health', '/api/admin/support', '/api/student/exams'])
    assert.equal((await W.t1.get(u)).status, 403, `teacher GET ${u}`);
  assert.equal((await W.t1.post('/api/admin/users', { email: 'x@sec.test.local', name: 'X', role: 'admin' })).status, 403, 'a teacher cannot create accounts');
  assert.equal((await W.t1.post('/api/academics/subjects', { name: 'Chem' })).status, 403);
  for (const u of ['/api/exams', '/api/questions', '/api/student/exams', '/api/dashboard'])
    assert.equal((await W.owner.get(u)).status, 403, `administrator GET ${u} (teacher/student areas)`);
});

test('teacher isolation: a teacher cannot see or change another teacher\'s exams, attempts, classes or students', async () => {
  const t2 = W.t2, s1 = W.ids['s1@sec.test.local'];
  for (const u of [`/api/exams/${W.e1}`, `/api/exams/${W.e1}/results`, `/api/exams/${W.e1}/enrollment`, `/api/exams/${W.e1}/export.csv`, `/api/exams/${W.e1}/report.pdf`, `/api/attempts/${W.att1}`,
    `/api/classes/${W.c1}`, `/api/classes/${W.c1}/members.csv`, `/api/students/${s1}`, `/api/insights/students/${s1}`, `/api/exams/${W.e1}/roster`])
    assert.equal((await t2.get(u)).status, 404, `teacher 2 GET ${u}`);
  for (const [m, u, b] of [['put', `/api/exams/${W.e1}`, { title: 'pwned' }], ['post', `/api/exams/${W.e1}/close`], ['delete', `/api/exams/${W.e1}`], ['post', `/api/exams/${W.e1}/release`],
    ['post', `/api/attempts/${W.att1}/extend`, { minutes: 60 }], ['patch', `/api/classes/${W.c1}`, { name: 'pwned' }], ['post', `/api/classes/${W.c1}/members/${s1}/reset-password`]]) {
    const r = await (m === 'delete' ? t2.del(u, b) : t2[m](u, b)); assert.equal(r.status, 404, `teacher 2 ${m.toUpperCase()} ${u}`);
  }
  assert.equal((await db.prepare('SELECT title FROM exams WHERE id=?').get(W.e1)).title, 'Sec exam one', 'nothing changed');
  const found = ok(await t2.get('/api/search?q=Sec exam')).items; assert.equal(found.some(x => x.link && x.link.includes(`/${W.e1}`)), false, 'search does not reveal another teacher\'s exam');
  const list = ok(await t2.get('/api/students')); assert.deepEqual(list.items.map(x => x.email), ['s3@sec.test.local'], 'only students from the teacher\'s own classes');
});

test('student isolation: a student cannot read or change another student\'s attempt, answers, results or notifications, nor reach unassigned exams', async () => {
  const s2 = W.stu['s2@sec.test.local'], s3 = W.stu['s3@sec.test.local'];
  for (const u of [`/api/student/attempts/${W.att1}`, `/api/student/attempts/${W.att1}/result`, `/api/student/attempts/${W.att1}/result.pdf`]) assert.equal((await s2.get(u)).status, 404, `other student GET ${u}`);
  assert.equal((await s2.put(`/api/student/attempts/${W.att1}/answers`, { items: [] })).status, 404);
  assert.equal((await s2.post(`/api/student/attempts/${W.att1}/submit`, {})).status, 404);
  assert.equal((await s2.post(`/api/student/attempts/${W.att1}/events`, { kind: 'blur' })).status, 404);
  assert.equal((await db.prepare('SELECT status FROM attempts WHERE id=?').get(W.att1)).status, 'in_progress', 'still open');
  // s3 is in teacher 2's class: teacher 1's exam does not exist for them
  assert.equal((await s3.get(`/api/student/exams/${W.e1}`)).status, 404); assert.equal((await s3.post(`/api/student/exams/${W.e1}/start`)).status, 404);
  assert.deepEqual(ok(await s3.get('/api/student/exams')).items.map(e => e.id), [W.e2]);
});

test('administrator restrictions: a non-owner administrator cannot touch administrators, owners, roles or support access', async () => {
  const a2 = W.a2, ownerId = (await db.prepare("SELECT id FROM users WHERE email='owner@sec.test.local'").get()).id;
  for (const [m, u, b] of [['post', '/api/admin/users', { email: 'a3@sec.test.local', name: 'A3', role: 'admin' }], ['post', `/api/admin/users/${ownerId}/reset-password`], ['patch', `/api/admin/users/${ownerId}`, { email: 'x@sec.test.local' }],
    ['post', `/api/admin/users/${ownerId}/deactivate`], ['post', `/api/admin/users/${W.ids['t1@sec.test.local']}/role`, { role: 'admin' }], ['post', '/api/admin/support', { name: 'D', email: 'd@sec.test.local', days: 1, scope: 'read', reason: 'x' }]]) {
    const r = await a2[m](u, b); assert.equal(r.status, 403, `non-owner ${m} ${u}`); assert.equal(r.data.code, 'owner_only');
  }
  // fields that are not editable through the generic update are ignored, not applied (no mass assignment)
  const t1 = W.ids['t1@sec.test.local'];
  await a2.patch(`/api/admin/users/${t1}`, { name: 'Teacher One', role: 'admin', is_owner: 1, permissions: '{}', pw_hash: 'x' });
  const row = await db.prepare('SELECT role,is_owner,pw_hash FROM users WHERE id=?').get(t1);
  assert.equal(row.role, 'teacher'); assert.equal(Number(row.is_owner), 0); assert.notEqual(row.pw_hash, 'x');
  const created = ok(await W.owner.post('/api/admin/users', { email: 'plain@sec.test.local', name: 'Plain', role: 'teacher', is_owner: 1, status: 'active', must_change: 0 }));
  const p = await db.prepare('SELECT is_owner,must_change FROM users WHERE id=?').get(created.id); assert.equal(Number(p.is_owner), 0); assert.equal(Number(p.must_change), 1);
});

test('SEC-01: only an administrator can remove a teacher from a class; teachers can still remove students', async () => {
  ok(await W.owner.post(`/api/classes/${W.c1}/members`, { email: 't2@sec.test.local' })); // teacher 2 now co-teaches class 1
  const t2id = W.ids['t2@sec.test.local'], t1id = W.ids['t1@sec.test.local'], member = async id => !!await db.prepare('SELECT 1 FROM class_members WHERE class_id=? AND user_id=?').get(W.c1, id);
  const r = await W.t1.del(`/api/classes/${W.c1}/members/${t2id}`); assert.equal(r.status, 403); assert.match(r.data.error, /administrator/);
  assert.equal(await member(t2id), true, 'the co-teacher is still a member');
  assert.equal((await W.t2.del(`/api/classes/${W.c1}/members/${t1id}`)).status, 403, 'nor the other way round');
  assert.equal((await W.t1.del(`/api/classes/${W.c1}/members/${t1id}`)).status, 403, 'nor themselves');
  ok(await W.owner.del(`/api/classes/${W.c1}/members/${t2id}`)); assert.equal(await member(t2id), false, 'an administrator can');
  ok(await W.owner.post(`/api/classes/${W.c1}/members`, { email: 's3@sec.test.local' }));
  ok(await W.t1.del(`/api/classes/${W.c1}/members/${W.ids['s3@sec.test.local']}`)); assert.equal(await member(W.ids['s3@sec.test.local']), false, 'a teacher removes a student as before');
});
