const express = require('express');
const fs = require('fs');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const { wrap, fail, notFound, idOf, paging, text } = require('../lib/http');
const { audit } = require('../lib/audit');
const B = require('../lib/backup');
const { insertUser, EMAIL_RE, friendly } = require('../lib/users');
const SET = require('../lib/settings');
const CSV = require('../lib/csv');
const OTP = require('../lib/otp');
const mailer = require('../lib/mailer');
const LIFE = require('../lib/userLifecycle');
const { testEmail } = require('../lib/emailTemplates');
const { HttpError } = require('../lib/http');
const r = express.Router();
r.use(A.requireAuth({ roles: ['admin'] }));

async function createUser(actor, { email, name, role, student_number }) {
  email = String(email || '').trim().toLowerCase(); if (!EMAIL_RE.test(email)) fail('Enter a valid email address.');
  name = text(name, 80, { min: 1, label: 'Name' });
  if (await db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) fail('An account with that email already exists.');
  const temp = A.tempPassword(), id = await insertUser(actor, { email, name, role, student_number, pw_hash: await A.hashPw(temp) });
  return { id, email, name, role, temp_password: temp };
}
// Owner rule: administrator and support accounts can be changed (status, password, details, deletion) ONLY by an owner. Any
// administrator still manages teachers and students. This stops any non-owner administrator from taking over a top account.
const OWNER_ONLY = 'Only an owner can change administrator or support accounts. Ask the school\'s owner.';
async function guardTarget(actor, userId) {
  const t = await db.prepare('SELECT role FROM users WHERE id=?').get(userId);
  if (t && ['admin', 'support'].includes(t.role) && !A.isOwner(actor)) throw new HttpError(403, OWNER_ONLY, { code: 'owner_only' });
}
async function resetPassword(actor, userId) {
  await guardTarget(actor, userId);
  const u = await db.prepare('SELECT id,email,status FROM users WHERE id=?').get(userId); if (!u || u.status === 'deleted') notFound();
  const temp = A.tempPassword();
  await db.prepare('UPDATE users SET pw_hash=?,must_change=1 WHERE id=?').run(await A.hashPw(temp), u.id);
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  await OTP.invalidateFor(u.id); // a code issued under the old password must not survive the reset
  await audit(actor, 'user.password_reset', 'user', u.id, { email: u.email });
  return temp;
}
// Sort keys map to fixed SQL (never text from the request).
const SORTS = { name: 'lower(name),id', '-name': 'lower(name) DESC,id', created: 'created,id', '-created': 'created DESC,id', last_login: 'last_login NULLS FIRST,id', '-last_login': 'last_login DESC NULLS LAST,id', role: 'role,lower(name)' };
r.get('/users', wrap(async (req, res) => {
  const { page, size, offset } = paging(req), q = `%${String(req.query.q || '').trim()}%`, role = ['admin', 'teacher', 'student', 'support'].includes(req.query.role) ? req.query.role : null, status = ['active', 'suspended'].includes(req.query.status) ? req.query.status : null;
  const w = "WHERE status<>'deleted' AND (name ILIKE ? OR email ILIKE ? OR student_number ILIKE ?) AND (?::text IS NULL OR role=?) AND (?::text IS NULL OR status=?)", p = [q, q, q, role, role, status, status];
  const total = (await db.prepare(`SELECT COUNT(*) n FROM users ${w}`).get(...p)).n;
  res.json({ total, page, size, items: (await db.prepare(`SELECT id,email,name,role,student_number,status,created,last_login,email_verified_at,otp_exempt,is_owner,support_until,support_scope FROM users ${w} ORDER BY ${SORTS[req.query.sort] || 'role,name'} LIMIT ? OFFSET ?`).all(...p, size, offset)).map(u => ({ ...u, otp_required: OTP.requiredFor(u) })), otp_mode: OTP.config().mode, you_are_owner: A.isOwner(req.user) });
}));
// Administrative user list for download: no password hashes, tokens or temporary credentials.
r.get('/users/export.csv', wrap(async (req, res) => {
  const role = ['admin', 'teacher', 'student'].includes(req.query.role) ? req.query.role : null, q = `%${String(req.query.q || '').trim()}%`, iso = ms => ms ? new Date(ms).toISOString() : '';
  const rows = await db.prepare("SELECT id,name,email,role,student_number,status,created,last_login FROM users WHERE status<>'deleted' AND (name ILIKE ? OR email ILIKE ? OR COALESCE(student_number,'') ILIKE ?) AND (?::text IS NULL OR role=?) ORDER BY role,lower(name),id").all(q, q, q, role, role);
  await audit(req.user, 'users.export', 'user', null, { role });
  await CSV.sendCsv(res, 'users', ['user_id', 'full_name', 'email', 'role', 'student_number', 'account_status', 'created_at', 'last_login'], (function* () { for (const u of rows) yield [u.id, u.name, u.email, u.role, u.student_number || '', u.status, iso(u.created), iso(u.last_login)]; })());
}));
r.post('/users', wrap(async (req, res) => {
  if (!['admin', 'teacher', 'student'].includes(req.body.role)) fail(req.body.role === 'support' ? 'Support access is granted on the Support access page, with an end date.' : 'Choose a role.');
  if (req.body.role === 'admin' && !A.isOwner(req.user)) throw new HttpError(403, 'Only an owner can create administrator accounts.', { code: 'owner_only' });
  res.json(await createUser(req.user, req.body));
}));
r.patch('/users/:id', wrap(async (req, res) => {
  await guardTarget(req.user, idOf(req.params.id));
  const id = idOf(req.params.id), u = await db.prepare('SELECT * FROM users WHERE id=?').get(id); if (!u || u.status === 'deleted') notFound(); // a deleted account is final
  if (req.body.status) {
    if (!['active', 'suspended'].includes(req.body.status)) fail('Invalid status.');
    if (id === req.user.id) fail('You cannot suspend your own account.');
    try { await db.prepare('UPDATE users SET status=? WHERE id=?').run(req.body.status, id); } catch (e) { if (e?.code === '23001') throw new HttpError(409, /owner/.test(e.message) ? LIFE.LAST_OWNER : LIFE.LAST_ADMIN); throw e; } // database guard: never the last active administrator
    if (req.body.status === 'suspended') { await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); await OTP.invalidateFor(id); }
    await audit(req.user, 'user.status', 'user', id, { from: u.status, to: req.body.status });
  }
  const changes = {};
  if (req.body.name !== undefined) { const n = text(req.body.name, 80, { min: 1, label: 'Name' }); if (n !== u.name) { await db.prepare('UPDATE users SET name=? WHERE id=?').run(n, id); changes.name = [u.name, n]; } }
  if (req.body.email !== undefined) {
    const em = String(req.body.email).trim().toLowerCase(); if (!EMAIL_RE.test(em) || em.length > 254) fail('Enter a valid email address.');
    // A new address has not proven anything yet: forget the old verification and cancel any code that was sent to the old address.
    if (em !== u.email) { try { await db.prepare('UPDATE users SET email=?, email_verified_at=NULL WHERE id=?').run(em, id); } catch (e) { throw friendly(e); } await OTP.invalidateFor(id); changes.email = [u.email, em]; }
  }
  if (req.body.student_number !== undefined) {
    if (u.role !== 'student') fail('Only student accounts have a student number.');
    const sn = String(req.body.student_number ?? '').trim(); if (sn && !/^[\p{L}\p{N}][\p{L}\p{N} ._\/-]{0,29}$/u.test(sn)) fail('Use letters, digits, space and . _ / - only (maximum 30 characters).');
    if ((sn || null) !== (u.student_number || null)) { try { await db.prepare('UPDATE users SET student_number=? WHERE id=?').run(sn || null, id); } catch (e) { throw friendly(e); } changes.student_number = [u.student_number, sn || null]; }
  }
  if (req.body.otp_exempt !== undefined) {
    // Students without a working mailbox can be allowed to sign in with a password only. Never staff (also enforced by a database trigger).
    if (u.role !== 'student') fail('Only student accounts can be exempt from email verification.');
    const ex = req.body.otp_exempt === true || req.body.otp_exempt === 1 || req.body.otp_exempt === 'true' ? 1 : 0;
    if (ex !== u.otp_exempt) { await db.prepare('UPDATE users SET otp_exempt=? WHERE id=?').run(ex, id); await OTP.invalidateFor(id); changes.otp_exempt = [!!u.otp_exempt, !!ex]; }
  }
  if (Object.keys(changes).length) await audit(req.user, 'user.update', 'user', id, { changes });
  res.json({ ok: true });
}));
// ---- user lifecycle (see lib/userLifecycle.js). Same admin-only router guard as everything here; every rule is enforced in the engine. ----
r.post('/users/:id/deactivate', wrap(async (req, res) => { await guardTarget(req.user, idOf(req.params.id)); res.json(await LIFE.deactivate(req.user, idOf(req.params.id), req.body.reason)); }));
r.post('/users/:id/restore', wrap(async (req, res) => { await guardTarget(req.user, idOf(req.params.id)); res.json(await LIFE.restore(req.user, idOf(req.params.id), req.body.reason)); }));
r.delete('/users/:id', wrap(async (req, res) => { await guardTarget(req.user, idOf(req.params.id)); res.json(await LIFE.remove(req.user, idOf(req.params.id), req.body || {})); }));
r.post('/users/:id/reset-password', wrap(async (req, res) => res.json({ temp_password: await resetPassword(req.user, idOf(req.params.id)) })));
// ---- email delivery diagnostics (administrator only). Never returns the app password, only whether one is set. ----
let lastEmailCheck = null;
const emailState = () => ({ mode: OTP.config().mode, configured: mailer.configured(), sender: mailer.configured() ? OTP.maskEmail(mailer.senderAddress()) : null, app_base_url: mailer.baseUrl() || null,
  secret_from_environment: !!(process.env.OTP_SECRET && process.env.OTP_SECRET.length >= 32), last_check: lastEmailCheck,
  limits: (({ ttlMs, challengeMs, cooldownMs, ...rest }) => ({ ...rest, ttl_seconds: ttlMs / 1000, session_seconds: challengeMs / 1000, resend_cooldown_seconds: cooldownMs / 1000 }))(OTP.config()) });
r.get('/email-status', wrap((req, res) => res.json(emailState())));
r.post('/email-status/verify', wrap(async (req, res) => { // opens an authenticated SMTP session and closes it; sends nothing
  const v = await mailer.verify(); lastEmailCheck = { at: Date.now(), ok: v.ok, kind: v.kind || null, message: v.ok ? 'Connected and signed in to the mail server.' : v.message };
  await audit(req.user, 'system.email_check', 'system', null, { ok: v.ok, kind: v.kind || null }); res.json(emailState());
}));
r.post('/email-test', wrap(async (req, res) => { // sends one real message to the administrator's own address; limited to 5 per hour
  if (!mailer.configured()) throw new HttpError(503, mailer.MESSAGES.not_configured, { code: 'otp_unavailable' });
  const now = Date.now(), w = await OTP.wait('test', { userId: req.user.id }, 3600e3, 5, now); if (w) throw new HttpError(429, `Test emails are limited to 5 per hour. Try again in ${Math.ceil(w / 60)} minutes.`);
  const set = await SET.get(), m = testEmail({ schoolName: set.school_name, brandColor: set.brand_color, baseUrl: mailer.baseUrl() });
  await OTP.record('test', req.user.id, null, now);
  try { await mailer.sendMail({ to: req.user.email, ...m }); }
  catch (e) { lastEmailCheck = { at: Date.now(), ok: false, kind: e.kind || 'unknown', message: e.message }; await audit(req.user, 'system.email_test', 'system', null, { ok: false, kind: e.kind || 'unknown' }); throw new HttpError(502, `${e.message} Check the server log for details.`, { code: 'otp_delivery_failed' }); }
  lastEmailCheck = { at: Date.now(), ok: true, kind: null, message: 'The mail server accepted the test message.' };
  await audit(req.user, 'system.email_test', 'system', null, { ok: true }); res.json({ ok: true, to: OTP.maskEmail(req.user.email) });
}));
r.post('/subjects', wrap(async (req, res) => {
  const name = text(req.body.name, 60, { min: 1, label: 'Subject name' });
  try { const id = (await db.prepare('INSERT INTO subjects(name) VALUES(?) RETURNING id').run(name)).lastInsertRowid; await audit(req.user, 'subject.create', 'subject', id, { name }); res.json({ id }); }
  catch { fail('That subject already exists.'); }
}));
r.get('/audit', wrap(async (req, res) => {
  const { page, size, offset } = paging(req, 50, 200), f = [], p = [];
  if (req.query.action) { f.push('action ILIKE ?'); p.push(`${String(req.query.action)}%`); }
  if (req.query.actor) { f.push('actor_email ILIKE ?'); p.push(`%${String(req.query.actor)}%`); }
  if (Number(req.query.from)) { f.push('ts>=?'); p.push(Number(req.query.from)); }
  if (Number(req.query.to)) { f.push('ts<=?'); p.push(Number(req.query.to)); }
  const w = f.length ? 'WHERE ' + f.join(' AND ') : '';
  res.json({ total: (await db.prepare(`SELECT COUNT(*) n FROM audit ${w}`).get(...p)).n, page, size, items: await db.prepare(`SELECT * FROM audit ${w} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...p, size, offset) });
}));
// School settings (time zone, language, calendar, pass mark, grading scale, terms, branding). Everyone signed in can READ them; only administrators change them.
r.put('/settings', wrap(async (req, res) => { const { before, after } = await SET.update(req.body || {}); await audit(req.user, 'settings.update', 'system', null, { before, after }); res.json(after); }));
r.get('/health', wrap(async (req, res) => {
  const n = async t => (await db.prepare(`SELECT COUNT(*) n FROM ${t}`).get()).n;
  const last = await db.prepare("SELECT MAX(ts) t FROM audit WHERE action='system.db_check'").get();
  const t0 = process.hrtime.bigint(); await db.prepare('SELECT 1').get(); const dbMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
  res.json({ ok: true, version: require('../package.json').version, db_latency_ms: dbMs, latest_migration: (await db.prepare('SELECT MAX(version) v FROM schema_migrations').get()).v, migrations: (await db.prepare('SELECT COUNT(*) n FROM schema_migrations').get()).n,
    sessions_active: (await db.prepare('SELECT COUNT(*) n FROM sessions WHERE expires>?').get(Date.now())).n, notifications_unread: (await db.prepare('SELECT COUNT(*) n FROM notifications WHERE read_at IS NULL').get()).n,
    login_failures_24h: (await db.prepare('SELECT COUNT(*) n FROM login_failures WHERE ts>?').get(Date.now() - 864e5)).n, uptime_s: Math.round(process.uptime()), db_bytes: (await db.prepare('SELECT pg_database_size(current_database()) n').get()).n, users: await n('users'), exams: await n('exams'), attempts_in_progress: (await db.prepare("SELECT COUNT(*) n FROM attempts WHERE status='in_progress'").get()).n, last_check: last?.t || null, node: process.version });
}));
// Read-only consistency check of the database (see lib/backup.js). Backups themselves are made by Supabase and by `npm run backup` (docs/RECOVERY.md).
r.post('/backup', wrap(async (req, res) => {
  const v = await B.check(db); await audit(req.user, 'system.db_check', 'system', null, { ok: v.ok, issues: v.issues.length });
  res.json({ verify: v });
}));

/* ===================================================== v4: overview, profiles, permissions, exam oversight ===================================================== */
const INS = require('../lib/insights');
const OPS = require('../lib/examOps');
const PDF = require('../lib/pdf');
const E = require('../lib/enroll');
const N = require('../lib/notify');
const P = require('../lib/policy');
const { conflict, timeOrNull } = require('../lib/http');

r.get('/overview', wrap(async (req, res) => res.json(await INS.adminOverview())));
r.get('/report.pdf', wrap(async (req, res) => {
  const o = await INS.adminOverview(), set = await SET.get();
  await audit(req.user, 'report.export_pdf', 'system', null, { report: 'overview' });
  PDF.send(res, 'platform-report', PDF.build({ title: 'Platform performance report', subtitle: set.school_name,
    meta: [['Generated', PDF.when(Date.now(), set.timezone)], ['Students (active)', String(o.users.students)], ['Teachers (active)', String(o.users.teachers)], ['Exams', `${o.exams.total} total · ${o.exams.active} active · ${o.exams.completed} completed · ${o.exams.scheduled} scheduled · ${o.exams.draft} draft`],
      ['Graded results', String(o.performance.results)], ['Average score', o.performance.average == null ? '-' : o.performance.average + '%'], ['Pass rate', o.performance.pass_rate == null ? '-' : o.performance.pass_rate + '%'], ['Grading backlog', `${o.attempts.grading_backlog} answers awaiting a teacher`]],
    sections: [{ heading: 'How these figures are calculated', text: o.rules }],
    bars: [{ title: 'Average score by subject', max: 100, items: o.subjects.map(s => ({ label: s.subject, value: s.average, suffix: '%' })) }].filter(b => b.items.length),
    tables: [{ title: 'Subject performance', head: ['Subject', 'Exams', 'Results', 'Average %', 'Pass rate %'], widths: [170, 60, 60, 70, 70], rows: o.subjects.map(s => [s.subject, String(s.exams), String(s.results), String(s.average ?? '-'), String(s.pass_rate ?? '-')]) },
      { title: 'Class performance', head: ['Class', 'Results', 'Average %', 'Pass rate %'], widths: [200, 70, 80, 80], rows: o.classes.map(c => [c.name, String(c.results), String(c.average ?? '-'), String(c.pass_rate ?? '-')]) },
      { title: 'Participation in recent exams', head: ['Exam', 'Teacher', 'Eligible', 'Submitted', 'Rate %'], widths: [170, 110, 60, 60, 50], rows: o.participation.map(p => [p.title, p.owner, String(p.eligible), String(p.submitted), String(p.rate ?? '-')]) },
      { title: 'Monthly trend', head: ['Month', 'Submissions', 'Average %'], widths: [120, 120, 120], rows: o.trend.map(t => [t.month, String(t.submissions), String(t.average ?? '-')]) }],
    footer: `${set.product_name} · confidential` }));
}));

// One account's profile: details, permissions, classes, activity (audit entries by or about the account) and, for students, results.
r.get('/users/:id', wrap(async (req, res) => {
  const id = idOf(req.params.id), u = await db.prepare('SELECT id,email,name,role,student_number,status,created,last_login,email_verified_at,otp_exempt,must_change,permissions FROM users WHERE id=?').get(id);
  if (!u || u.status === 'deleted') notFound();
  const out = { user: { ...u, permissions: u.role === 'teacher' ? A.parsePerms(u.permissions) : null, otp_required: OTP.requiredFor(u) }, permission_labels: A.PERMS,
    sessions: (await db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=? AND expires>?').get(id, Date.now())).n,
    classes: await db.prepare("SELECT c.id,c.name,c.section,c.academic_year,m.role FROM class_members m JOIN classes c ON c.id=m.class_id WHERE m.user_id=? ORDER BY c.archived,c.name").all(id),
    activity: await db.prepare("SELECT id,ts,actor_email,action,resource,resource_id FROM audit WHERE actor_id=? OR (resource='user' AND resource_id=?) ORDER BY id DESC LIMIT 40").all(id, id) };
  if (u.role === 'student') out.results = await INS.studentReport(req.user, id);
  if (u.role === 'teacher') out.exams = await db.prepare("SELECT id,title,status,updated FROM exams WHERE owner_id=? ORDER BY updated DESC LIMIT 30").all(id);
  res.json(out);
}));
r.patch('/users/:id/permissions', wrap(async (req, res) => {
  const id = idOf(req.params.id), u = await db.prepare('SELECT id,role,status,permissions FROM users WHERE id=?').get(id);
  if (!u || u.status === 'deleted') notFound(); if (u.role !== 'teacher') fail('Permissions apply to teacher accounts only. Administrators always have every permission.');
  const before = A.parsePerms(u.permissions), after = { ...before };
  for (const k of Object.keys(A.PERMS)) if (req.body[k] !== undefined) after[k] = !!req.body[k];
  await db.prepare('UPDATE users SET permissions=? WHERE id=?').run(JSON.stringify(after), id);
  await audit(req.user, 'user.permissions', 'user', id, { before, after }); res.json({ permissions: after });
}));

// ---- Exam oversight. Administrators see and manage every exam's status and schedule. Question content stays with the owning teacher
// (who writes, marks and answers for it); an administrator can create a draft and assign it to a teacher. Marks are never edited here. ----
const anyExam = async req => { const e = await db.prepare('SELECT * FROM exams WHERE id=?').get(idOf(req.params.id)); if (!e) notFound(); return e; };
r.get('/exams', wrap(async (req, res) => {
  const { page, size, offset } = paging(req, 25, 100), w = ['true'], p = [];
  if (req.query.q) { w.push("(e.title ILIKE ? OR u.name ILIKE ?)"); p.push(`%${String(req.query.q).trim()}%`, `%${String(req.query.q).trim()}%`); }
  if (Number(req.query.owner_id)) { w.push('e.owner_id=?'); p.push(Number(req.query.owner_id)); }
  if (Number(req.query.subject_id)) { w.push('e.subject_id=?'); p.push(Number(req.query.subject_id)); }
  if (req.query.year) { w.push('lower(e.academic_year)=lower(?)'); p.push(String(req.query.year)); }
  const sub = c => `(SELECT COUNT(*) FROM attempts a WHERE a.exam_id=e.id AND ${c})`;
  let rows = (await db.prepare(`SELECT e.id,e.title,e.status,e.opens,e.closes,e.minutes,e.pass_mark,e.academic_year,e.term,e.cancelled_at,e.updated,e.published_at,u.name owner,u.id owner_id,s.name subject,
      (SELECT COUNT(*) FROM exam_questions q WHERE q.exam_id=e.id) questions, ${sub("a.status<>'in_progress'")} submitted, ${sub("a.status='in_progress'")} in_progress, ${sub("a.status<>'in_progress' AND a.grading_status='pending'")} pending
    FROM exams e JOIN users u ON u.id=e.owner_id LEFT JOIN subjects s ON s.id=e.subject_id WHERE ${w.join(' AND ')} ORDER BY e.updated DESC`).all(...p)).map(e => ({ ...e, phase: OPS.phase(e) }));
  if (req.query.phase) rows = rows.filter(e => e.phase === req.query.phase || (req.query.phase === 'cancelled' && e.cancelled_at));
  res.json({ total: rows.length, page, size, items: rows.slice(offset, offset + size),
    facets: { teachers: await db.prepare("SELECT id,name FROM users WHERE role='teacher' AND status<>'deleted' ORDER BY lower(name)").all(), subjects: await db.prepare('SELECT id,name FROM subjects WHERE archived=0 ORDER BY name').all() } });
}));
r.post('/exams', wrap(async (req, res) => {
  const owner = Number(req.body.owner_id), t = owner && await db.prepare("SELECT id,name FROM users WHERE id=? AND role='teacher' AND status='active'").get(owner);
  if (!t) fail('Choose an active teacher to own the exam (they will add questions and mark it).');
  const title = text(req.body.title, 120, { min: 1, label: 'Title' }), sid = Number(req.body.subject_id) || null; if (sid && !await db.prepare('SELECT 1 FROM subjects WHERE id=?').get(sid)) fail('Unknown subject.');
  const minutes = Math.floor(Number(req.body.minutes) || 30); if (!(minutes >= 1 && minutes <= 600)) fail('Duration must be between 1 and 600 minutes.');
  const opens = timeOrNull(req.body.opens), closes = timeOrNull(req.body.closes); if (opens && closes && closes <= opens) fail('The closing time must be after the opening time.');
  const pm = req.body.pass_mark === '' || req.body.pass_mark == null ? null : Number(req.body.pass_mark); if (pm != null && !(pm >= 0 && pm <= 100)) fail('The pass mark must be between 0 and 100 percent.');
  const now = Date.now(), id = (await db.prepare('INSERT INTO exams(owner_id,subject_id,title,instructions,minutes,opens,closes,pass_mark,academic_year,term,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id')
    .run(t.id, sid, title, text(req.body.instructions, 5000), minutes, opens, closes, pm, text(req.body.academic_year, 20) || null, text(req.body.term, 30) || null, now, now)).lastInsertRowid;
  await audit(req.user, 'exam.create', 'exam', id, { owner_id: t.id, by_admin: true });
  await N.notifySafe([t.id], { kind: 'system', title: `New exam assigned to you: ${title}`, body: `${req.user.name} created this draft for you. Add the questions and publish it when it is ready.`, link: `#/t/exam/${id}/edit` });
  res.json({ id });
}));
r.get('/exams/:id', wrap(async (req, res) => {
  const e = await anyExam(req), set = await SET.get(), pm = P.passMarkFor(e, set);
  const eqs = await db.prepare('SELECT type,marks,topic,difficulty,subject_id FROM exam_questions WHERE exam_id=? ORDER BY pos').all(e.id);
  const cnt = async c => (await db.prepare(`SELECT COUNT(*) n FROM attempts WHERE exam_id=? AND ${c}`).get(e.id)).n;
  const results = (await db.prepare(`SELECT a.id,a.attempt_no,a.status,a.submitted_at,a.score,a.total,a.grading_status,a.released_at,u.name,u.student_number,
      (SELECT COUNT(*) FROM attempt_events v WHERE v.attempt_id=a.id AND v.kind IN ('multi_session')) multi_session
    FROM attempts a JOIN users u ON u.id=a.student_id WHERE a.exam_id=? ORDER BY lower(u.name),a.attempt_no LIMIT 500`).all(e.id)).map(a => { const g = a.grading_status === 'graded' && a.status !== 'in_progress' && a.total > 0; return { ...a, percent: g ? Math.round(a.score / a.total * 1000) / 10 : null, result: g ? P.passFail(a.score, a.total, pm) : null }; });
  res.json({ exam: { ...e, phase: OPS.phase(e), access_code: undefined, access_code_set: !!e.access_code, blueprint: JSON.parse(e.blueprint || '[]') },
    owner: await db.prepare('SELECT id,name,email FROM users WHERE id=?').get(e.owner_id), subject: e.subject_id ? (await db.prepare('SELECT name FROM subjects WHERE id=?').get(e.subject_id))?.name : null,
    classes: await db.prepare('SELECT c.id,c.name,c.section FROM exam_classes ec JOIN classes c ON c.id=ec.class_id WHERE ec.exam_id=? ORDER BY c.name').all(e.id),
    questions: eqs.length, total_marks: Math.round(eqs.reduce((s, q) => s + q.marks, 0) * 100) / 100, pass_mark: pm,
    by_type: eqs.reduce((m, q) => { m[q.type] = (m[q.type] || 0) + 1; return m; }, {}), blueprint_report: await OPS.blueprintReport(e, eqs),
    summary: { eligible: (await E.summary(e.id)).eligible, in_progress: await cnt("status='in_progress'"), submitted: await cnt("status<>'in_progress'"), pending: await cnt("status<>'in_progress' AND grading_status='pending'"), finalized: await cnt('finalized_at IS NOT NULL'), released: await cnt('released_at IS NOT NULL') },
    results });
}));
r.patch('/exams/:id', wrap(async (req, res) => {
  const e = await anyExam(req), b = req.body || {};
  if (e.status === 'draft') {
    const minutes = b.minutes !== undefined ? Math.floor(Number(b.minutes)) : e.minutes; if (!(minutes >= 1 && minutes <= 600)) fail('Duration must be between 1 and 600 minutes.');
    const ma = b.max_attempts !== undefined ? Math.floor(Number(b.max_attempts)) : e.max_attempts; if (!(ma >= 1 && ma <= 5)) fail('Attempts must be between 1 and 5.');
    const opens = 'opens' in b ? timeOrNull(b.opens) : e.opens, closes = 'closes' in b ? timeOrNull(b.closes) : e.closes; if (opens && closes && closes <= opens) fail('The closing time must be after the opening time.');
    const pm = b.pass_mark === undefined ? e.pass_mark : (b.pass_mark === '' || b.pass_mark === null ? null : Number(b.pass_mark)); if (pm != null && !(pm >= 0 && pm <= 100)) fail('The pass mark must be between 0 and 100 percent.');
    const title = b.title !== undefined ? text(b.title, 120, { min: 1, label: 'Title' }) : e.title, ins = b.instructions !== undefined ? text(b.instructions, 5000) : e.instructions;
    await db.prepare('UPDATE exams SET title=?,instructions=?,minutes=?,max_attempts=?,opens=?,closes=?,pass_mark=?,updated=? WHERE id=?').run(title, ins, minutes, ma, opens, closes, pm, Date.now(), e.id);
    await audit(req.user, 'exam.update', 'exam', e.id, { by_admin: true, before: { title: e.title, minutes: e.minutes, max_attempts: e.max_attempts, opens: e.opens, closes: e.closes, pass_mark: e.pass_mark }, after: { title, minutes, max_attempts: ma, opens, closes, pass_mark: pm } });
    return res.json({ ok: true });
  }
  res.json(await OPS.updateSettings(req.user, e, b));
}));
const act = (name, fn) => r.post('/exams/:id/' + name, wrap(async (req, res) => res.json(await fn(req, await anyExam(req)))));
act('close', async (req, e) => { if (e.status !== 'published') conflict('Only published exams can be closed.'); await db.prepare("UPDATE exams SET status='closed',updated=? WHERE id=?").run(Date.now(), e.id); await audit(req.user, 'exam.close', 'exam', e.id, { by_admin: true }); return { ok: true }; });
act('reopen', async (req, e) => { if (e.status !== 'closed') conflict('Only closed exams can be reopened.'); if (e.cancelled_at) conflict('A cancelled exam cannot be reopened.'); await db.prepare("UPDATE exams SET status='published',updated=? WHERE id=?").run(Date.now(), e.id); await audit(req.user, 'exam.reopen', 'exam', e.id, { by_admin: true }); return { ok: true }; });
act('archive', async (req, e) => { if (e.status === 'published') conflict('Close the exam before archiving it.'); await db.prepare("UPDATE exams SET status='archived',updated=? WHERE id=?").run(Date.now(), e.id); await audit(req.user, 'exam.archive', 'exam', e.id, { by_admin: true }); return { ok: true }; });
act('unpublish', async (req, e) => OPS.unpublish(req.user, e.id));
act('cancel', async (req, e) => OPS.cancel(req.user, e.id, req.body.reason));
act('publish', async (req, e) => {
  if (e.status !== 'draft') conflict('Only drafts can be published.');
  const { examIssues } = require('../lib/validate'), { loadEqs } = require('../lib/grading');
  const eqs = await loadEqs(e.id), cls = (await db.prepare('SELECT COUNT(*) n FROM exam_classes WHERE exam_id=?').get(e.id)).n + await E.directCount(e.id), issues = await examIssues(e, eqs, cls);
  if (issues.length) throw new HttpError(400, 'Fix these problems before publishing.', { issues });
  const nq = eqs.filter(q => !q.source_qid).length; if (nq) fail('Some questions are not in the teacher\'s question bank yet. Ask the owning teacher to publish this exam from their editor.');
  await db.prepare("UPDATE exams SET status='published',published_at=?,updated=?,version=version+1 WHERE id=? AND status='draft'").run(Date.now(), Date.now(), e.id);
  await audit(req.user, 'exam.publish', 'exam', e.id, { by_admin: true, questions: eqs.length }); return { ok: true, notified: await OPS.announcePublished(e) };
});

/* ===================================================== school ownership: roles, owners, support access ===================================================== */
const SUP = require('../lib/support');
const ownerOnly = (req, msg) => { if (!A.isOwner(req.user)) throw new HttpError(403, msg || OWNER_ONLY, { code: 'owner_only' }); };
const restrictMsg = e => e?.code === '23001' ? new HttpError(409, /owner/.test(e.message) ? LIFE.LAST_OWNER : LIFE.LAST_ADMIN) : e;
// Staff role changes (teacher <-> administrator). Students are never converted: their records belong to the student role.
r.post('/users/:id/role', wrap(async (req, res) => {
  ownerOnly(req, 'Only an owner can change roles.');
  const id = idOf(req.params.id), to = req.body.role; if (!['admin', 'teacher'].includes(to)) fail('A staff member can be a teacher or an administrator.');
  if (id === req.user.id) fail('You cannot change your own role.');
  const u = await db.prepare('SELECT id,role,status,is_owner FROM users WHERE id=?').get(id); if (!u || u.status === 'deleted') notFound();
  if (!['admin', 'teacher'].includes(u.role)) fail('Only teacher and administrator accounts can change role.');
  if (u.is_owner) fail('Remove owner status first.');
  if (u.role === to) return res.json({ ok: true, role: to });
  try { await db.prepare('UPDATE users SET role=?, permissions=? WHERE id=?').run(to, '{}', id); } catch (e) { throw restrictMsg(e); }
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); // the new role applies from the next sign-in
  await audit(req.user, 'user.role', 'user', id, { from: u.role, to }); res.json({ ok: true, role: to });
}));
r.post('/users/:id/owner', wrap(async (req, res) => {
  ownerOnly(req, 'Only an owner can add or remove owners.');
  const id = idOf(req.params.id), on = !!req.body.owner, u = await db.prepare('SELECT id,role,status,is_owner FROM users WHERE id=?').get(id);
  if (!u || u.status === 'deleted') notFound(); if (on && (u.role !== 'admin' || u.status !== 'active')) fail('Only an active administrator can become an owner.');
  try { await db.prepare('UPDATE users SET is_owner=? WHERE id=?').run(on ? 1 : 0, id); } catch (e) { throw restrictMsg(e); }
  await audit(req.user, on ? 'owner.add' : 'owner.remove', 'user', id, {}); res.json({ ok: true, is_owner: on });
}));
// Support access. Any administrator can SEE who has access (transparency); only an owner can grant or revoke it.
const supportRow = u => ({ id: u.id, name: u.name, email: u.email, status: u.status, scope: u.support_scope, scope_label: SUP.SCOPE_LABEL[u.support_scope], until: u.support_until, granted_by: u.granted_by_name || null, last_login: u.last_login, created: u.created,
  active: u.status === 'active' && !SUP.expired(u) });
r.get('/support', wrap(async (req, res) => {
  const rows = await db.prepare("SELECT u.*, g.name granted_by_name FROM users u LEFT JOIN users g ON g.id=u.support_granted_by WHERE u.role='support' AND u.status<>'deleted' ORDER BY u.support_until DESC").all();
  res.json({ items: rows.map(supportRow), max_days: SUP.MAX_DAYS, scopes: SUP.SCOPE_LABEL, you_are_owner: A.isOwner(req.user) });
}));
r.post('/support', wrap(async (req, res) => {
  ownerOnly(req, 'Only an owner can grant support access.');
  const email = String(req.body.email || '').trim().toLowerCase(); if (!EMAIL_RE.test(email) || email.length > 254) fail('Enter the support person\'s own email address (sign-in codes are sent there).');
  const name = text(req.body.name, 80, { min: 1, label: 'Name' }), days = Math.floor(Number(req.body.days));
  if (!(days >= 1 && days <= SUP.MAX_DAYS)) fail(`Support access lasts 1 to ${SUP.MAX_DAYS} days.`);
  const scope = Object.keys(SUP.SCOPE_LABEL).includes(req.body.scope) ? req.body.scope : fail('Choose what support may see.');
  const reason = text(req.body.reason, 300, { min: 3, label: 'Reason' }), until = Date.now() + days * 864e5, temp = A.tempPassword(), hash = await A.hashPw(temp);
  const ex = await db.prepare('SELECT id,role,status FROM users WHERE email=?').get(email);
  if (ex && ex.role !== 'support') fail('That email already belongs to a school account. Support needs its own separate account.');
  if (ex && ex.status === 'deleted') fail('That support account was permanently deleted. Use another email address.');
  let id;
  if (ex) { // the same helper again: a fresh grant on the existing support account
    id = ex.id; await db.prepare("UPDATE users SET name=?, pw_hash=?, must_change=1, status='active', support_until=?, support_scope=?, support_granted_by=? WHERE id=?").run(name, hash, until, scope, req.user.id, id);
    await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); await OTP.invalidateFor(id);
  } else {
    try { id = (await db.prepare("INSERT INTO users(email,name,role,pw_hash,must_change,created,support_until,support_scope,support_granted_by) VALUES(?,?,'support',?,1,?,?,?,?) RETURNING id").run(email, name, hash, Date.now(), until, scope, req.user.id)).lastInsertRowid; }
    catch (e) { throw friendly(e); }
  }
  await audit(req.user, 'support.grant', 'user', id, { email, scope, days, until, reason });
  res.json({ id, email, until, scope, temp_password: temp });
}));
r.post('/support/:id/revoke', wrap(async (req, res) => {
  ownerOnly(req, 'Only an owner can revoke support access.');
  const id = idOf(req.params.id), u = await db.prepare("SELECT id,status,support_until FROM users WHERE id=? AND role='support'").get(id); if (!u || u.status === 'deleted') notFound();
  const now = Date.now();
  await db.prepare("UPDATE users SET status='suspended', support_until=LEAST(support_until, ?) WHERE id=?").run(now, id);
  await db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); await OTP.invalidateFor(id);
  await audit(req.user, 'support.revoke', 'user', id, { reason: text(req.body.reason, 300) || null }); res.json({ ok: true });
}));
r.get('/support/:id/activity', wrap(async (req, res) => {
  const id = idOf(req.params.id); if (!await db.prepare("SELECT 1 FROM users WHERE id=? AND role='support'").get(id)) notFound();
  const { page, size, offset } = paging(req, 50, 200);
  res.json({ page, size, total: (await db.prepare('SELECT COUNT(*) n FROM audit WHERE actor_id=? OR (resource=\'user\' AND resource_id=? AND action LIKE \'support.%\')').get(id, id)).n,
    items: await db.prepare("SELECT id,ts,actor_email,action,detail FROM audit WHERE actor_id=? OR (resource='user' AND resource_id=? AND action LIKE 'support.%') ORDER BY id DESC LIMIT ? OFFSET ?").all(id, id, size, offset) });
}));

module.exports = r; module.exports.createUser = createUser; module.exports.resetPassword = resetPassword;
