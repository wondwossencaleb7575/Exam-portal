'use strict';
// Exam lifecycle operations shared by the teacher routes and the administrator oversight routes, so both follow exactly the same rules.
const { db, tx } = require('./db');
const { conflict, fail } = require('./http');
const { audit } = require('./audit');
const { submitAttempt } = require('./grading');
const N = require('./notify');
const BP = require('./blueprint');

const phase = (e, now = Date.now()) => e.status === 'published' ? (e.opens && now < e.opens ? 'scheduled' : (e.closes && now > e.closes ? 'closed' : 'active')) : e.status;

// Tell every entitled student that an exam is now available (or scheduled).
async function announcePublished(e) {
  const when = e.opens && e.opens > Date.now() ? 'It opens at the scheduled time shown on your dashboard.' : 'It is open now.';
  return await N.notifySafe(await N.studentsOfExam(e.id), { kind: 'exam_published', title: `New exam: ${e.title}`, body: `${when} Read the instructions before you start.`, link: `#/s/exam/${e.id}`, dedupe: `published:${e.id}:${e.version + 1}` });
}

// Unpublish: back to draft. Only while NOBODY has started it, so no attempt, answer or result can ever be orphaned.
async function unpublish(actor, examId) {
  let e;
  await tx(async () => {
    e = await db.prepare('SELECT * FROM exams WHERE id=? FOR UPDATE').get(examId);
    if (!e || e.status !== 'published') conflict('Only published exams can be unpublished.');
    if (await db.prepare('SELECT 1 FROM attempts WHERE exam_id=? LIMIT 1').get(e.id)) conflict('Students have already started this exam, so it cannot go back to draft. Close or cancel it instead.');
    await db.prepare("UPDATE exams SET status='draft',published_at=NULL,updated=? WHERE id=?").run(Date.now(), e.id);
  });
  await audit(actor, 'exam.unpublish', 'exam', e.id, { title: e.title });
  await N.notifySafe(await N.studentsOfExam(e.id), { kind: 'exam_cancelled', title: `Withdrawn: ${e.title}`, body: 'This exam was withdrawn for changes. You will be notified if it is published again.', link: '#/s' });
  return { ok: true };
}

// Cancel: the exam closes for everyone. Running attempts are submitted with the answers the server already holds (nothing is lost),
// and every entitled student is told. Results stay in the database and can still be reviewed.
async function cancel(actor, examId, reason) {
  const why = String(reason ?? '').trim().slice(0, 300); if (why.length < 3) fail('Give a short reason for cancelling (students will see it).');
  let e;
  await tx(async () => {
    e = await db.prepare('SELECT * FROM exams WHERE id=? FOR UPDATE').get(examId);
    if (!e || !['published', 'closed'].includes(e.status)) conflict('Only published or closed exams can be cancelled.');
    if (e.cancelled_at) conflict('This exam is already cancelled.');
    await db.prepare("UPDATE exams SET status='closed',cancelled_at=?,cancel_reason=?,updated=? WHERE id=?").run(Date.now(), why, Date.now(), e.id);
  });
  let submitted = 0;
  for (const a of await db.prepare("SELECT id FROM attempts WHERE exam_id=? AND status='in_progress'").all(e.id)) if ((await submitAttempt(a.id, 'auto_submitted')).changed) submitted++;
  await audit(actor, 'exam.cancel', 'exam', e.id, { title: e.title, reason: why, running_attempts_submitted: submitted });
  await N.notifySafe(await N.studentsOfExam(e.id), { kind: 'exam_cancelled', title: `Cancelled: ${e.title}`, body: why, link: '#/s', dedupe: `cancelled:${e.id}` });
  return { ok: true, running_attempts_submitted: submitted };
}

// Blueprint comparison for an exam's current questions.
async function blueprintReport(e, eqs) {
  let bp = []; try { bp = JSON.parse(e.blueprint || '[]'); } catch {}
  if (!bp.length) return null;
  const subjects = new Map((await db.prepare('SELECT id,name FROM subjects').all()).map(s => [s.id, s.name]));
  return BP.compare(bp, eqs, { subjectName: id => subjects.get(id) || null, fallbackSubject: subjects.get(e.subject_id) || null });
}

// Teachers notified when results are released to students.
async function announceReleased(examId, attemptIds) {
  if (!attemptIds.length) return 0;
  const e = await db.prepare('SELECT id,title FROM exams WHERE id=?').get(examId);
  const rows = await db.prepare('SELECT id,student_id FROM attempts WHERE id = ANY(?::bigint[])').all(attemptIds);
  let n = 0;
  for (const r of rows) n += await N.notifySafe([r.student_id], { kind: 'result_released', title: `Result available: ${e.title}`, body: 'Your teacher has released your result.', link: `#/s/result/${r.id}`, dedupe: `released:${r.id}` });
  return n;
}

// Limited changes allowed after publication (availability window, release policy, pass mark, integrity options). Each is audited.
async function updateSettings(actor, e, b = {}) {
  const { timeOrNull, bool, HttpError } = require('./http'), RELEASE = ['manual', 'on_finalize', 'immediate'];
  if (!['published', 'closed'].includes(e.status)) conflict('Only published or closed exams can use this.');
  const opens = 'opens' in b ? timeOrNull(b.opens) : e.opens, closes = 'closes' in b ? timeOrNull(b.closes) : e.closes;
  if (opens && closes && closes <= opens) fail('The closing time must be after the opening time.');
  const rm = b.release_mode ?? e.release_mode; if (!RELEASE.includes(rm)) fail('Choose a result-release mode.');
  const sa = 'show_answers' in b ? bool(b.show_answers) : e.show_answers;
  let pm = e.pass_mark;
  if (b.pass_mark !== undefined) {
    const v = b.pass_mark === '' || b.pass_mark === null ? null : Number(b.pass_mark); if (v != null && !(v >= 0 && v <= 100)) fail('The pass mark must be between 0 and 100 percent.');
    if (v !== pm && await db.prepare('SELECT 1 FROM attempts WHERE exam_id=? AND released_at IS NOT NULL LIMIT 1').get(e.id)) throw new HttpError(409, 'Results have already been released, so the pass mark is locked. Withhold the results first if it must change.');
    pm = v;
  }
  const sp = b.session_policy ?? e.session_policy; if (!['flag', 'block'].includes(sp)) fail('Choose how a second sign-in session is handled.');
  let ac = e.access_code; if (b.access_code !== undefined) { ac = String(b.access_code ?? '').trim() || null; if (ac && !/^[A-Za-z0-9]{4,12}$/.test(ac)) fail('The access code must be 4 to 12 letters or digits.'); }
  await db.prepare('UPDATE exams SET opens=?,closes=?,release_mode=?,show_answers=?,pass_mark=?,session_policy=?,access_code=?,updated=? WHERE id=?').run(opens, closes, rm, sa, pm, sp, ac, Date.now(), e.id);
  await audit(actor, 'exam.settings', 'exam', e.id, { before: { opens: e.opens, closes: e.closes, release_mode: e.release_mode, show_answers: e.show_answers, pass_mark: e.pass_mark, session_policy: e.session_policy, access_code_set: !!e.access_code }, after: { opens, closes, release_mode: rm, show_answers: sa, pass_mark: pm, session_policy: sp, access_code_set: !!ac } });
  return { ok: true };
}
module.exports = { updateSettings, phase, announcePublished, unpublish, cancel, blueprintReport, announceReleased };
