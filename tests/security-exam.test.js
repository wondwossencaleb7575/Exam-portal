'use strict';
// Security suite 5: examination integrity. Eligibility, the server-side clock, submit finality, answer-key secrecy, access codes (SEC-06)
// and single-sign-in enforcement. Times are moved with the privileged test connection, never by waiting.
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { start } = require('../server');
const { db } = require('../lib/db');
const adminQuery = require('./helpers/admin-db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const H = require('./helpers/client')(base), { ok, login } = H;
let W;
const CODE = 'ROOM42';

test('setup: both exams need the access code and block a second sign-in', async () => {
  W = await require('./helpers/world')(H, { ownerEmail: 'owner@sec.test.local', ownerPw: 'Owner-Pass-12345', accessCode: CODE, sessionPolicy: 'block' });
});

test('eligibility: drafts and other classes\' exams do not exist for a student', async () => {
  const draft = ok(await W.t1.post('/api/exams', { title: 'Draft only' })).id, s1 = W.stu['s1@sec.test.local'];
  assert.equal((await s1.get(`/api/student/exams/${draft}`)).status, 404); assert.equal((await s1.post(`/api/student/exams/${draft}/start`, { access_code: CODE })).status, 404);
  assert.equal((await s1.post(`/api/student/exams/${W.e2}/start`, { access_code: CODE })).status, 404, 'teacher 2\'s exam, not assigned to this student');
});

test('SEC-06: any wrong access code, including non-ASCII text of the same length, is a normal 403 that counts toward the limit', async () => {
  const s2 = W.stu['s2@sec.test.local'], fails = async () => (await adminQuery("SELECT COUNT(*)::int n FROM login_failures WHERE scope='account'")).rows[0].n;
  const n0 = await fails();
  for (const c of ['éééééé', 'ROOM4²', '😀😀😀', 'x'.repeat(5000), '']) { const r = await s2.post(`/api/student/exams/${W.e1}/start`, { access_code: c }); assert.equal(r.status, 403, JSON.stringify(c).slice(0, 20)); assert.equal(r.data.code, 'access_code'); }
  assert.equal(await fails(), n0 + 5, 'every wrong code was counted, the oversized and empty ones too (unchanged behaviour)');
  assert.equal((await s2.get(`/api/student/exams/${W.e1}`)).data.access_code, undefined, 'the code itself is never sent to students');
});

test('answer keys and explanations never reach a student before release, and the result is withheld until released', async () => {
  const s1 = W.stu['s1@sec.test.local'], a = ok(await s1.post(`/api/student/exams/${W.e1}/start`, { access_code: 'room42' }));
  W.att = a.attempt.id; const blob = JSON.stringify(a);
  assert.equal(blob.includes('SECRET-EXPLANATION'), false); assert.ok(a.questions.every(q => q.key === undefined && q.explanation === undefined));
  assert.equal(JSON.stringify(ok(await s1.get(`/api/student/attempts/${W.att}`))).includes('SECRET-EXPLANATION'), false);
  const eq = a.questions.find(q => q.type === 'tf').id;
  ok(await s1.put(`/api/student/attempts/${W.att}/answers`, { items: [{ eq_id: eq, value: 'true', seq: 1 }] }));
  ok(await s1.post(`/api/student/attempts/${W.att}/submit`, {}));
  const r = ok(await s1.get(`/api/student/attempts/${W.att}/result`)); assert.notEqual(r.result.state, 'released'); assert.equal(r.items, undefined);
  assert.equal(JSON.stringify(r).includes('SECRET-EXPLANATION'), false);
});

test('a submitted attempt is final: no more answers, a second submit changes nothing, focus events are ignored', async () => {
  const s1 = W.stu['s1@sec.test.local'], before = await db.prepare('SELECT status,submitted_at,receipt FROM attempts WHERE id=?').get(W.att);
  assert.equal((await s1.put(`/api/student/attempts/${W.att}/answers`, { items: [] })).status, 409);
  const again = ok(await s1.post(`/api/student/attempts/${W.att}/submit`, {})); assert.equal(again.already, true);
  assert.deepEqual(await db.prepare('SELECT status,submitted_at,receipt FROM attempts WHERE id=?').get(W.att), before);
  const n = (await db.prepare('SELECT COUNT(*) n FROM attempt_events WHERE attempt_id=?').get(W.att)).n;
  ok(await s1.post(`/api/student/attempts/${W.att}/events`, { kind: 'blur' })); assert.equal((await db.prepare('SELECT COUNT(*) n FROM attempt_events WHERE attempt_id=?').get(W.att)).n, n);
});

test('the clock is the server\'s: after the deadline (plus grace) answers are refused and the attempt is submitted automatically', async () => {
  const s2 = W.stu['s2@sec.test.local'];
  await adminQuery("DELETE FROM login_failures WHERE scope='account'"); // clear the access-code guesses made above
  const a = ok(await s2.post(`/api/student/exams/${W.e1}/start`, { access_code: CODE })), id = a.attempt.id;
  await adminQuery('UPDATE attempts SET deadline=$1 WHERE id=$2', [Date.now() - 3600e3, id]);
  const r = await s2.put(`/api/student/attempts/${id}/answers`, { items: [{ eq_id: a.questions[0].id, value: 'true', seq: 1 }] });
  assert.equal(r.status, 409); assert.equal(r.data.finalized, true);
  assert.equal((await db.prepare('SELECT status FROM attempts WHERE id=?').get(id)).status, 'auto_submitted');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM answers WHERE attempt_id=?').get(id)).n, 0, 'the late answer was not saved');
  const late = ok(await s2.post(`/api/student/attempts/${id}/submit`, { items: [{ eq_id: a.questions[0].id, value: 'true', seq: 2 }] })); assert.equal(late.already, true);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM answers WHERE attempt_id=?').get(id)).n, 0, 'nor through a late submit');
});

test('single sign-in: with "block", a second sign-in cannot open or answer a running exam, and the server records it', async () => {
  const s3 = W.stu['s3@sec.test.local'], a = ok(await s3.post(`/api/student/exams/${W.e2}/start`, { access_code: CODE })), id = a.attempt.id;
  const other = await login('s3@sec.test.local', 'Student-Pass-123');
  const r = await other.get(`/api/student/attempts/${id}`); assert.equal(r.status, 409); assert.equal(r.data.code, 'session_conflict');
  assert.equal((await other.put(`/api/student/attempts/${id}/answers`, { items: [] })).status, 409);
  assert.equal((await other.post(`/api/student/attempts/${id}/submit`, {})).status, 409, 'cannot submit someone else\'s window either');
  assert.ok(await db.prepare("SELECT 1 FROM attempt_events WHERE attempt_id=? AND kind='multi_session'").get(id), 'recorded for the teacher');
  ok(await s3.get(`/api/student/attempts/${id}`)); // the original sign-in carries on
  assert.equal((await W.t1.post(`/api/attempts/${id}/release-session`)).status, 404, 'only the exam\'s own teacher can release it');
});
