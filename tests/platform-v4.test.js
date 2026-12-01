'use strict';
// v4 platform features, end to end through the HTTP API against a real (throw-away) PostgreSQL database:
// academic structure, notifications and announcements, exam blueprints, access codes, multi-session integrity, unpublish/cancel,
// administrator oversight, teacher permissions, question-bank export/archive, analytics/insights scoping, global search scoping and PDF exports.
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'admin@t.local', ADMIN_PASSWORD: 'Admin-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { start } = require('../server');
const { db } = require('../lib/db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });

function client(ip) {
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', ...(cookie ? { cookie } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('sid=')) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : ct.includes('pdf') ? Buffer.from(await r.arrayBuffer()) : await r.text();
    return { status: r.status, data, headers: r.headers };
  };
  return { get: u => call('GET', u), post: (u, b) => call('POST', u, b || {}), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u, b) => call('DELETE', u, b), get cookie() { return cookie; } };
}
const ok = (r, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.data).slice(0, 400)); return r.data; };
const waitAdmin = async () => { for (let i = 0; i < 200 && !await db.prepare("SELECT 1 FROM users WHERE email='admin@t.local'").get(); i++) await new Promise(r => setTimeout(r, 20)); };
async function login(email, pw, next) { const c = client(); ok(await c.post('/api/auth/login', { email, password: pw })); if (next) { ok(await c.post('/api/auth/change-password', { current: pw, next })); } return c; }
const S = {};

test('setup: admin, two teachers, a class with section and year, three students', async () => {
  await waitAdmin();
  S.admin = await login('admin@t.local', 'Admin-Pass-12345');
  const t1 = ok(await S.admin.post('/api/admin/users', { email: 't1@t.local', name: 'Teacher One', role: 'teacher' }));
  const t2 = ok(await S.admin.post('/api/admin/users', { email: 't2@t.local', name: 'Teacher Two', role: 'teacher' }));
  S.t1 = await login('t1@t.local', t1.temp_password, 'Teacher-Pass-111'); S.t2 = await login('t2@t.local', t2.temp_password, 'Teacher-Pass-222'); S.t2id = t2.id; S.t1id = t1.id;
  // academic structure: admin creates a year and makes it current; teachers can read it, students cannot
  const y = ok(await S.admin.post('/api/academics/years', { name: '2026/27', starts_on: '2026-09-01', ends_on: '2027-07-01' }));
  ok(await S.admin.post(`/api/academics/years/${y.id}/current`)); S.year = y.id;
  assert.equal((await S.admin.post('/api/academics/years', { name: '2026/27' })).status, 409, 'year names are unique');
  assert.equal((await S.admin.post('/api/academics/years', { name: 'Bad', starts_on: '2027-01-01', ends_on: '2026-01-01' })).status, 400);
  const sub = ok(await S.admin.post('/api/academics/subjects', { name: 'Physics', code: 'PHY' })); S.physics = sub.id;
  assert.equal((await S.t1.post('/api/academics/subjects', { name: 'Chemistry' })).status, 403, 'teachers cannot change subjects');
  const ac = ok(await S.t1.get('/api/academics')); assert.ok(ac.years.some(x => x.name === '2026/27' && x.is_current === 1)); assert.ok(ac.subjects.some(s => s.name === 'Physics'));
  // a class without a year falls into the current year; section is stored
  const c = ok(await S.t1.post('/api/classes', { name: 'Grade 11', grade: '11', section: 'B' })); S.cls = c.id;
  const row = await db.prepare('SELECT academic_year,academic_year_id,section FROM classes WHERE id=?').get(c.id);
  assert.deepEqual([row.academic_year, Number(row.academic_year_id), row.section], ['2026/27', y.id, 'B']);
  assert.equal((await S.t1.patch(`/api/classes/${c.id}`, { section: '<script>' })).status, 400, 'sections are short plain labels');
  ok(await S.t1.patch(`/api/classes/${c.id}`, { name: 'Grade 11 Science', section: 'A' }));
  assert.equal((await db.prepare('SELECT name,section FROM classes WHERE id=?').get(c.id)).section, 'A');
  const imp = ok(await S.t1.post(`/api/classes/${c.id}/import-csv/commit`, { csv: 'student_number,full_name,email\nP1,Abebe One,s1@t.local\nP2,Beti Two,s2@t.local\nP3,Chala Three,s3@t.local' }));
  S.stu = {}; for (const cr of imp.credentials) S.stu[cr.email] = await login(cr.email, cr.temp_password, 'Student-Pass-123');
  S.studentIds = (await db.prepare("SELECT id FROM users WHERE role='student' ORDER BY id").all()).map(r => r.id);
  assert.equal(Object.keys(S.stu).length, 3);
});

test('exam builder: blueprint is validated and compared; access code and session policy are stored; teacher cannot see another teacher\'s exam', async () => {
  const t = S.t1, { id } = ok(await t.post('/api/exams', { title: 'Physics mid-term' })); S.exam = id;
  const qs = [
    { type: 'tf', stem: 'Light travels faster than sound.', key: { correct: 'true' }, marks: 2, topic: 'Waves', difficulty: 'easy' },
    { type: 'mcq', stem: 'Unit of force?', options: [{ id: 'a', text: 'Newton' }, { id: 'b', text: 'Joule' }], key: { correct: ['a'] }, marks: 2, topic: 'Mechanics', difficulty: 'easy' },
    { type: 'numeric', stem: 'g in m/s^2 (1 decimal)?', key: { value: 9.8, tol: 0.1 }, marks: 4, topic: 'Mechanics', difficulty: 'medium' },
    { type: 'written', stem: 'Explain inertia.', key: { guide: 'Newton 1' }, marks: 2, topic: 'Mechanics', difficulty: 'hard' }];
  const base_ = { title: 'Physics mid-term', minutes: 30, max_attempts: 2, release_mode: 'manual', class_ids: [S.cls], subject_id: S.physics, questions: qs };
  assert.equal((await t.put(`/api/exams/${id}`, { ...base_, blueprint: [{ dim: 'topic', key: 'Mechanics', percent: 80 }, { dim: 'topic', key: 'Waves', percent: 40 }] })).status, 400, 'shares over 100% are refused');
  assert.equal((await t.put(`/api/exams/${id}`, { ...base_, blueprint: [{ dim: 'difficulty', key: 'impossible', percent: 10 }] })).status, 400);
  assert.equal((await t.put(`/api/exams/${id}`, { ...base_, access_code: 'no spaces!' })).status, 400);
  const x = ok(await t.put(`/api/exams/${id}`, { ...base_, access_code: 'ROOM42', session_policy: 'block', blueprint: [{ dim: 'topic', key: 'Mechanics', percent: 80 }, { dim: 'topic', key: 'Waves', percent: 20 }, { dim: 'subject', key: 'Physics', percent: 100 }] }));
  assert.equal(x.exam.session_policy, 'block'); assert.equal(x.exam.access_code, 'ROOM42');
  const bp = x.blueprint_report; assert.equal(bp.total_marks, 10);
  assert.deepEqual(bp.rows.map(r => [r.key, r.actual, r.status]), [['Mechanics', 80, 'on_plan'], ['Waves', 20, 'on_plan'], ['Physics', 100, 'on_plan']], 'subject comes from the exam subject for typed questions');
  const v = ok(await t.post(`/api/exams/${id}/validate`)); assert.deepEqual(v.issues, []); assert.deepEqual(v.warnings, []);
  assert.equal((await S.t2.get(`/api/exams/${id}`)).status, 404, 'another teacher cannot open it');
  assert.equal((await S.stu['s1@t.local'].get(`/api/exams/${id}`)).status, 403);
});

test('publish notifies every entitled student; access code is required to start and wrong codes are limited', async () => {
  const r = ok(await S.t1.post(`/api/exams/${S.exam}/publish`)); assert.equal(r.notified, 3);
  const s1 = S.stu['s1@t.local'], n = ok(await s1.get('/api/notifications'));
  assert.equal(n.unread, 1); assert.equal(n.items[0].kind, 'exam_published'); assert.equal(n.items[0].link, `#/s/exam/${S.exam}`);
  const d = ok(await s1.get(`/api/student/exams/${S.exam}`)); assert.equal(d.access_code_required, true); assert.equal(d.access_code, undefined, 'the code itself is never sent to students');
  const list = ok(await s1.get('/api/student/exams')); assert.equal(list.items[0].access_code_required, true);
  assert.equal((await s1.post(`/api/student/exams/${S.exam}/start`)).data.code, 'access_code');
  assert.equal((await s1.post(`/api/student/exams/${S.exam}/start`, { access_code: 'WRONG1' })).status, 403);
  const a = ok(await s1.post(`/api/student/exams/${S.exam}/start`, { access_code: 'room42' })); S.att1 = a.attempt.id; // case-insensitive
  assert.equal(a.questions.length, 4); assert.ok(a.questions.every(q => q.key === undefined), 'no answer key reaches the browser');
  // another student guesses: after 10 wrong codes in 10 minutes they must wait
  const s3 = S.stu['s3@t.local'];
  for (let i = 0; i < 10; i++) assert.equal((await s3.post(`/api/student/exams/${S.exam}/start`, { access_code: 'NOPE' + i })).status, 403);
  assert.equal((await s3.post(`/api/student/exams/${S.exam}/start`, { access_code: 'ROOM42' })).status, 429);
  // notifications are private: s2 cannot mark s1's notification read
  const nid = n.items[0].id; assert.equal((await S.stu['s2@t.local'].post(`/api/notifications/${nid}/read`)).status, 404);
  ok(await s1.post(`/api/notifications/${nid}/read`)); assert.equal(ok(await s1.get('/api/notifications/count')).unread, 0);
});

test('integrity: a second LIVE sign-in on the same attempt is recorded and, with policy "block", refused; the teacher can release it', async () => {
  const s1b = await login('s1@t.local', 'Student-Pass-123'); // the same student signs in on another device; the first session is still alive
  const r = await s1b.get(`/api/student/attempts/${S.att1}`); assert.equal(r.status, 409); assert.equal(r.data.code, 'session_conflict');
  assert.equal((await s1b.put(`/api/student/attempts/${S.att1}/answers`, { items: [{ qid: 1, value: 'true', seq: 1 }] })).status, 409);
  const ev = await db.prepare("SELECT COUNT(*) n FROM attempt_events WHERE attempt_id=? AND kind='multi_session'").get(S.att1); assert.equal(ev.n, 1, 'recorded once per minute, not per request');
  const res = ok(await S.t1.get(`/api/exams/${S.exam}/results`)); const row = res.rows.find(x => x.id === S.att1); assert.equal(row.integrity, 'high'); assert.equal(row.ev_multi, 1);
  const detail = ok(await S.t1.get(`/api/attempts/${S.att1}`)); assert.equal(detail.attempt.session_hash, undefined, 'session hashes never leave the server'); assert.ok(detail.timeline.some(e => e.kind === 'multi_session'));
  ok(await S.t1.post(`/api/attempts/${S.att1}/release-session`));
  const p = ok(await s1b.get(`/api/student/attempts/${S.att1}`)); S.s1b = s1b; S.eq = p.questions.map(q => q.id);
  assert.equal((await S.stu['s1@t.local'].get(`/api/student/attempts/${S.att1}`)).status, 409, 'now the ORIGINAL device is the second session');
  // when the owning session ends (sign-out), another session simply takes over: nobody is locked out by an expired sign-in
  ok(await s1b.post('/api/auth/logout'));
  ok(await S.stu['s1@t.local'].get(`/api/student/attempts/${S.att1}`));
  assert.ok(await db.prepare("SELECT 1 FROM attempt_events WHERE attempt_id=? AND kind='session_rebind'").get(S.att1));
});

test('submission, grading queue, finalize and release notify the student; student analytics count released results only', async () => {
  const s1 = S.stu['s1@t.local'], p = ok(await s1.get(`/api/student/attempts/${S.att1}`)), byType = Object.fromEntries(p.questions.map(q => [q.type, q.id]));
  ok(await s1.put(`/api/student/attempts/${S.att1}/answers`, { items: [{ qid: byType.tf, value: 'true', seq: 1 }, { qid: byType.mcq, value: 'a', seq: 1 }, { qid: byType.numeric, value: '9.8', seq: 1 }, { qid: byType.written, value: 'An object keeps moving.', seq: 1 }] }));
  const sub = ok(await s1.post(`/api/student/attempts/${S.att1}/submit`, { items: [] })); assert.ok(sub.receipt);
  assert.equal(ok(await s1.get('/api/student/performance')).summary.exams, 0, 'nothing released yet, so nothing is shown');
  const q = ok(await S.t1.get('/api/grading/queue')); assert.equal(q.items.length, 1); assert.equal(q.items[0].pending, 1);
  assert.equal(ok(await S.t2.get('/api/grading/queue')).items.length, 0, 'another teacher\'s queue is empty');
  ok(await S.t1.put(`/api/attempts/${S.att1}/grade`, { eq_id: byType.written, marks: 1, feedback: 'Good start' }));
  ok(await S.t1.post(`/api/exams/${S.exam}/finalize`));
  assert.equal(ok(await S.t1.post(`/api/exams/${S.exam}/release`)).released, 1);
  const n = ok(await s1.get('/api/notifications')); assert.ok(n.items.some(x => x.kind === 'result_released' && x.link === `#/s/result/${S.att1}`));
  const perf = ok(await s1.get('/api/student/performance'));
  assert.equal(perf.summary.exams, 1); assert.equal(perf.summary.average, 90); assert.equal(perf.history[0].result, 'pass');
  assert.deepEqual(perf.subjects.map(s => [s.subject, s.average]), [['Physics', 90]]);
  assert.ok(perf.topics.some(t => t.topic === 'Waves' && t.percent === 100));
  const pdf = await s1.get(`/api/student/attempts/${S.att1}/result.pdf`); assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-type'), /pdf/); assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.data.toString('latin1').includes('Abebe One'), 'the PDF names the student');
  assert.equal((await S.stu['s2@t.local'].get(`/api/student/attempts/${S.att1}/result.pdf`)).status, 404, 'another student cannot download it');
});

test('insights and reports: teacher sees own exams only; minimum sample size is respected; PDFs are real PDFs', async () => {
  const x = ok(await S.t1.get('/api/insights')); assert.equal(x.results, 1); assert.deepEqual(x.most_missed, [], 'one response is below the minimum sample, so nothing is ranked');
  assert.equal(x.students.length, 1); assert.equal(x.students[0].average, 90);
  assert.equal((await S.t2.get(`/api/insights?exam_id=${S.exam}`)).status, 404, 'cannot point the report at another teacher\'s exam');
  assert.equal(ok(await S.t2.get('/api/insights')).results, 0);
  const pdf = await S.t1.get(`/api/exams/${S.exam}/report.pdf`); assert.equal(pdf.status, 200); assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-'); assert.match(pdf.data.toString('latin1'), /%%EOF\n$/);
  assert.equal((await S.t2.get(`/api/exams/${S.exam}/report.pdf`)).status, 404);
  const sr = ok(await S.t1.get(`/api/insights/students/${S.studentIds[0]}`)); assert.equal(sr.results.length, 1);
  assert.equal((await S.t2.get(`/api/insights/students/${S.studentIds[0]}`)).status, 404, 'a teacher who does not teach the student cannot see them');
});

test('administrator: overview, exam oversight, create a draft for a teacher, cancel notifies students', async () => {
  const a = S.admin, o = ok(await a.get('/api/admin/overview'));
  assert.equal(o.users.students, 3); assert.equal(o.users.teachers, 2); assert.equal(o.exams.total, 1); assert.equal(o.performance.results, 1); assert.equal(o.performance.average, 90);
  assert.deepEqual(o.subjects.map(s => s.subject), ['Physics']); assert.equal(o.participation[0].eligible, 3);
  assert.equal((await S.t1.get('/api/admin/overview')).status, 403);
  const list = ok(await a.get('/api/admin/exams')); assert.equal(list.total, 1); assert.equal(list.items[0].owner, 'Teacher One');
  const det = ok(await a.get(`/api/admin/exams/${S.exam}`)); assert.equal(det.exam.access_code, undefined); assert.equal(det.exam.access_code_set, true); assert.equal(det.summary.submitted, 1);
  assert.equal((await a.patch(`/api/admin/exams/${S.exam}`, { pass_mark: 60 })).status, 409, 'same rule as for teachers: the pass mark is locked once results are released');
  const closes = Date.now() + 864e5; ok(await a.patch(`/api/admin/exams/${S.exam}`, { closes })); // published: limited changes, audited
  assert.equal(Number((await db.prepare('SELECT closes FROM exams WHERE id=?').get(S.exam)).closes), closes);
  assert.equal((await a.post(`/api/admin/exams/${S.exam}/unpublish`)).status, 409, 'cannot go back to draft once students started');
  // a draft for teacher two: the teacher is notified and owns it
  const { id } = ok(await a.post('/api/admin/exams', { owner_id: S.t2id, title: 'Chemistry quiz', minutes: 20 }));
  assert.equal((await db.prepare('SELECT owner_id FROM exams WHERE id=?').get(id)).owner_id, S.t2id);
  assert.ok(ok(await S.t2.get('/api/notifications')).items.some(n => n.link === `#/t/exam/${id}/edit`));
  assert.equal((await a.post('/api/admin/exams', { owner_id: S.studentIds[0], title: 'x' })).status, 400, 'only a teacher can own an exam');
  // cancel: s2 has not started; every entitled student is told why
  assert.equal((await a.post(`/api/admin/exams/${S.exam}/cancel`, { reason: '' })).status, 400);
  ok(await a.post(`/api/admin/exams/${S.exam}/cancel`, { reason: 'Power cut in the exam hall' }));
  const n2 = ok(await S.stu['s2@t.local'].get('/api/notifications')); assert.ok(n2.items.some(x => x.kind === 'exam_cancelled' && x.body === 'Power cut in the exam hall'));
  assert.equal((await S.t1.post(`/api/exams/${S.exam}/reopen`)).status, 409, 'a cancelled exam cannot be reopened');
  assert.ok(await db.prepare("SELECT 1 FROM audit WHERE action='exam.cancel' AND resource_id=?").get(S.exam));
  const pdf = await a.get('/api/admin/report.pdf'); assert.equal(pdf.status, 200); assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  const prof = ok(await a.get(`/api/admin/users/${S.studentIds[0]}`)); assert.equal(prof.results.length, 1); assert.ok(prof.classes.length);
});

test('unpublish returns an untouched exam to draft and tells students it was withdrawn', async () => {
  const t = S.t1, { id } = ok(await t.post('/api/exams', { title: 'Withdrawn quiz' }));
  ok(await t.put(`/api/exams/${id}`, { title: 'Withdrawn quiz', minutes: 10, max_attempts: 1, release_mode: 'manual', class_ids: [S.cls], questions: [{ type: 'tf', stem: 'Yes?', key: { correct: 'true' }, marks: 1 }] }));
  ok(await t.post(`/api/exams/${id}/publish`)); ok(await t.post(`/api/exams/${id}/unpublish`));
  assert.equal((await db.prepare('SELECT status FROM exams WHERE id=?').get(id)).status, 'draft');
  assert.ok(ok(await S.stu['s3@t.local'].get('/api/notifications')).items.some(n => n.title === 'Withdrawn: Withdrawn quiz'));
});

test('teacher permissions: switched off by an administrator, enforced by the server', async () => {
  const before = ok(await S.admin.get(`/api/admin/users/${S.t2id}`)); assert.equal(before.user.permissions.create_classes, true, 'default = everything v3 allowed');
  ok(await S.admin.patch(`/api/admin/users/${S.t2id}/permissions`, { create_classes: false, export_data: false }));
  assert.equal((await S.t2.post('/api/classes', { name: 'Nope' })).status, 403);
  assert.equal((await S.t2.get('/api/questions/export.csv')).status, 403);
  ok(await S.t1.post('/api/classes', { name: 'Allowed class' }));
  assert.equal((await S.admin.patch(`/api/admin/users/${S.studentIds[0]}/permissions`, { create_classes: true })).status, 400);
  assert.equal((await S.t1.patch(`/api/admin/users/${S.t2id}/permissions`, { create_classes: true })).status, 403);
  ok(await S.admin.patch(`/api/admin/users/${S.t2id}/permissions`, { create_classes: true, export_data: true }));
  ok(await S.t2.post('/api/classes', { name: 'Allowed again' }));
});

test('question bank: category filter, CSV export in the import format (round trip), archive and restore', async () => {
  const t = S.t1;
  const { id } = ok(await t.post('/api/questions', { type: 'numeric', stem: 'Speed of light (x10^8 m/s)?', key: { value: 3, tol: 0.1 }, marks: 2, topic: 'Waves', category: 'Unit 3', subject_id: S.physics }));
  ok(await t.post('/api/questions', { type: 'short', stem: 'SI unit of charge?', key: { accepted: ['coulomb', 'C'] }, marks: 1, topic: 'Electricity', category: 'Unit 4' }));
  const l = ok(await t.get('/api/questions?category=Unit%203')); assert.equal(l.total, 1); assert.ok(l.categories.includes('Unit 4'));
  const csv = await t.get('/api/questions/export.csv'); assert.equal(csv.status, 200);
  const QI = require('../lib/questionImport'); assert.ok(csv.data.replace(/^﻿/, '').startsWith(QI.COLUMNS.join(',')));
  // importing the export into ANOTHER teacher's bank validates every row (the round trip is lossless for these types)
  const prev = ok(await S.t2.post('/api/questions/import/preview', { csv: csv.data }));
  assert.equal(prev.summary.invalid, 0, JSON.stringify(prev.rows?.filter(r => r.errors?.length)).slice(0, 400)); assert.ok(prev.summary.valid >= 2);
  ok(await t.del(`/api/questions/${id}`)); assert.equal(ok(await t.get('/api/questions?archived=1')).total, 1);
  ok(await t.post(`/api/questions/${id}/restore`)); assert.equal(ok(await t.get('/api/questions?archived=1')).total, 0);
  assert.equal((await S.t2.post(`/api/questions/${id}/restore`)).status, 404, 'only the owner can restore');
});

test('announcements reach exactly their audience; search is scoped by role', async () => {
  const r = ok(await S.admin.post('/api/notifications/announcements', { audience: 'teachers', title: 'Staff meeting', body: 'Friday 3pm in the library.' }));
  assert.equal(r.recipients, 2);
  assert.ok(ok(await S.t1.get('/api/notifications')).items.some(n => n.kind === 'announcement'));
  assert.ok(!ok(await S.stu['s2@t.local'].get('/api/notifications')).items.some(n => n.kind === 'announcement'));
  assert.equal(ok(await S.stu['s2@t.local'].get('/api/notifications/announcements')).total, 0, 'students do not see staff announcements');
  assert.equal((await S.t1.post('/api/notifications/announcements', { audience: 'all', title: 'Hi', body: 'x' })).status, 403);
  const sT = ok(await S.t1.get('/api/search?q=Physics')).items; assert.ok(sT.some(i => i.type === 'exam'));
  assert.equal(ok(await S.t2.get('/api/search?q=Physics')).items.filter(i => i.type === 'exam').length, 0, 'teacher two does not find teacher one\'s exam');
  const sS = ok(await S.stu['s2@t.local'].get('/api/search?q=Abebe')).items; assert.equal(sS.length, 0, 'students cannot search people');
  assert.ok(ok(await S.admin.get('/api/search?q=Abebe')).items.some(i => i.type === 'user'));
});

test('login limiter is stored in the database (works across serverless instances) and holds the per-account limit', async () => {
  const c = client(); for (let i = 0; i < 8; i++) assert.equal((await c.post('/api/auth/login', { email: 's2@t.local', password: 'wrong-' + i })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: 's2@t.local', password: 'Student-Pass-123' })).status, 429);
  const rows = await db.prepare("SELECT key_hash FROM login_failures WHERE scope='account'").all();
  assert.ok(rows.length >= 8); assert.ok(rows.every(r => /^[0-9a-f]{32,64}$/.test(r.key_hash)), 'only hashes are stored, never the e-mail');
});

test('school settings: branding fields are validated and public', async () => {
  assert.equal((await S.admin.put('/api/admin/settings', { contact_email: 'not-an-email' })).status, 400);
  ok(await S.admin.put('/api/admin/settings', { school_name: 'Haramaya University Model School', short_name: 'HUMS', product_name: 'Eagle Labs Exam Portal', footer_note: 'Built by Eagle Labs' }));
  const s = ok(await client().get('/api/settings')); assert.equal(s.short_name, 'HUMS'); assert.equal(s.footer_note, 'Built by Eagle Labs');
});
