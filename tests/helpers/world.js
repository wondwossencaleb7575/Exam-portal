'use strict';
// A small fake school for the security suites (no real people): owner admin, two teachers each with a class of fake students, and one
// published exam per teacher. All addresses end in .test.local; all passwords are throw-away test values.
const { db } = require('../../lib/db');
module.exports = async function world({ client, ok, login }, { ownerEmail, ownerPw, accessCode = null, sessionPolicy = 'flag' } = {}) {
  for (let i = 0; i < 300 && !await db.prepare('SELECT 1 FROM users WHERE email=?').get(ownerEmail); i++) await new Promise(r => setTimeout(r, 20));
  const W = { owner: await login(ownerEmail, ownerPw), stu: {}, ids: {} };
  const mk = async (email, role) => { const u = ok(await W.owner.post('/api/admin/users', { email, name: role + ' ' + email.split('@')[0], role })); W.ids[email] = u.id; return u; };
  const t1 = await mk('t1@sec.test.local', 'teacher'), t2 = await mk('t2@sec.test.local', 'teacher'), a2 = await mk('a2@sec.test.local', 'admin');
  W.t1 = await login('t1@sec.test.local', t1.temp_password, 'Teacher-One-111'); W.t2 = await login('t2@sec.test.local', t2.temp_password, 'Teacher-Two-222');
  W.a2 = await login('a2@sec.test.local', a2.temp_password, 'Admin-Two-2222'); // an administrator who is NOT an owner
  W.c1 = ok(await W.t1.post('/api/classes', { name: 'Sec 9A', grade: '9' })).id; W.c2 = ok(await W.t2.post('/api/classes', { name: 'Sec 9B', grade: '9' })).id;
  const imp = async (t, c, rows) => { for (const cr of ok(await t.post(`/api/classes/${c}/import-csv/commit`, { csv: 'student_number,full_name,email\n' + rows })).credentials) { W.stu[cr.email] = await login(cr.email, cr.temp_password, 'Student-Pass-123'); W.ids[cr.email] = (await db.prepare('SELECT id FROM users WHERE email=?').get(cr.email)).id; } };
  await imp(W.t1, W.c1, 'S1,Student One,s1@sec.test.local\nS2,Student Two,s2@sec.test.local'); await imp(W.t2, W.c2, 'S3,Student Three,s3@sec.test.local');
  const exam = async (t, cls, title) => {
    const { id } = ok(await t.post('/api/exams', { title }));
    ok(await t.put(`/api/exams/${id}`, { title, minutes: 30, max_attempts: 2, release_mode: 'manual', class_ids: [cls], access_code: accessCode, session_policy: sessionPolicy, questions: [
      { type: 'tf', stem: 'Water boils at 100 C at sea level.', key: { correct: 'true' }, marks: 1, explanation: 'SECRET-EXPLANATION' },
      { type: 'mcq', stem: 'Pick a', options: [{ id: 'a', text: 'a' }, { id: 'b', text: 'b' }], key: { correct: ['a'] }, marks: 1 }] }));
    ok(await t.post(`/api/exams/${id}/publish`)); return id;
  };
  W.e1 = await exam(W.t1, W.c1, 'Sec exam one'); W.e2 = await exam(W.t2, W.c2, 'Sec exam two');
  return W;
};
