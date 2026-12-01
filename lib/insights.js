'use strict';
// Analytics and "question performance intelligence". Every figure is computed from real attempts and grades; nothing is estimated or invented.
// Population rules (repeated in the API answers so the screens can state them):
//   * scores count only for submitted attempts whose grading is complete ('graded'), with a positive total;
//   * "best attempt" = each student's highest-scoring graded attempt per exam (as in lib/analytics.js);
//   * a question or topic needs at least MIN_N responses before it is ranked, so one student cannot make a question look "hard";
//   * students only ever see RELEASED results about themselves.
const { db } = require('./db');
const SET = require('./settings');
const P = require('./policy');
const E = require('./enroll');
const MIN_N = 5;
const r1 = v => v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10;
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const ph = n => Array(n).fill('?').join(',');
const pct = (s, t) => t > 0 ? s / t * 100 : null;

/* ---------------------------------------------------------------- student ---------------------------------------------------------------- */
async function studentPerformance(uid) {
  const set = await SET.get();
  const rows = await db.prepare(`SELECT a.id,a.exam_id,a.attempt_no,a.score,a.total,a.submitted_at,e.title,e.pass_mark,e.subject_id,COALESCE(s.name,'No subject') subject
    FROM attempts a JOIN exams e ON e.id=a.exam_id LEFT JOIN subjects s ON s.id=e.subject_id
    WHERE a.student_id=? AND a.released_at IS NOT NULL AND a.status<>'in_progress' AND a.total>0 ORDER BY a.submitted_at`).all(uid);
  const history = rows.map(a => { const p = pct(a.score, a.total), pm = P.passMarkFor(a, set); return { attempt_id: a.id, exam_id: a.exam_id, exam: a.title, subject: a.subject, attempt_no: a.attempt_no, submitted_at: a.submitted_at, score: a.score, total: a.total, percent: r1(p), pass_mark: pm, result: P.passFail(a.score, a.total, pm), letter: P.letterFor(r1(p), set.grading_scale) }; });
  const best = new Map(); for (const h of history) { const c = best.get(h.exam_id); if (!c || h.percent > c.percent) best.set(h.exam_id, h); }
  const bestList = [...best.values()], subj = new Map();
  for (const h of bestList) { const s = subj.get(h.subject) || { subject: h.subject, p: [], pass: 0 }; s.p.push(h.percent); if (h.result === 'pass') s.pass++; subj.set(h.subject, s); }
  const topicRows = await db.prepare(`SELECT COALESCE(NULLIF(btrim(q.topic),''),'(no topic)') topic, SUM(g.marks) got, SUM(q.marks) max, COUNT(*) n
    FROM grades g JOIN exam_questions q ON q.id=g.eq_id JOIN attempts a ON a.id=g.attempt_id
    WHERE a.student_id=? AND a.released_at IS NOT NULL AND g.status<>'pending' GROUP BY 1`).all(uid);
  const topics = topicRows.filter(t => t.max > 0).map(t => ({ topic: t.topic, percent: r1(t.got / t.max * 100), questions: t.n })).sort((a, b) => b.percent - a.percent);
  const typeRows = await db.prepare(`SELECT q.type, SUM(g.marks) got, SUM(q.marks) max, COUNT(*) n FROM grades g JOIN exam_questions q ON q.id=g.eq_id JOIN attempts a ON a.id=g.attempt_id
    WHERE a.student_id=? AND a.released_at IS NOT NULL AND g.status<>'pending' GROUP BY q.type`).all(uid);
  const pending = (await db.prepare("SELECT COUNT(*) n FROM attempts WHERE student_id=? AND status<>'in_progress' AND released_at IS NULL").get(uid)).n;
  const ps = bestList.map(h => h.percent);
  return {
    rules: 'Only results your teachers have released are included. Each exam counts once, using your best released attempt. Topics need at least 3 marked questions to be listed as a strength or an area to improve.',
    summary: { exams: bestList.length, average: r1(mean(ps)), best: ps.length ? r1(Math.max(...ps)) : null, passed: bestList.filter(h => h.result === 'pass').length, awaiting_release: pending,
      trend: ps.length >= 2 ? r1(bestList[bestList.length - 1].percent - bestList[0].percent) : null },
    history: history.reverse(),
    trend: bestList.map(h => ({ label: h.exam, at: h.submitted_at, percent: h.percent })),
    subjects: [...subj.values()].map(s => ({ subject: s.subject, exams: s.p.length, average: r1(mean(s.p)), passed: s.pass })).sort((a, b) => b.average - a.average),
    topics,
    strengths: topics.filter(t => t.questions >= 3 && t.percent >= 75).slice(0, 5),
    improve: topics.filter(t => t.questions >= 3 && t.percent < 50).sort((a, b) => a.percent - b.percent).slice(0, 5),
    types: typeRows.filter(t => t.max > 0).map(t => ({ type: t.type, percent: r1(t.got / t.max * 100), questions: t.n }))
  };
}

/* ---------------------------------------------------------------- teacher ---------------------------------------------------------------- */
// Best graded attempt per (exam, student) for a set of exams, optionally limited to the students of one class.
async function bestAttempts(examIds, classId) {
  if (!examIds.length) return [];
  const cls = classId ? " AND EXISTS(SELECT 1 FROM class_members cm WHERE cm.class_id=? AND cm.user_id=a.student_id AND cm.role='student')" : '';
  const rows = await db.prepare(`SELECT a.id,a.exam_id,a.student_id,a.score,a.total FROM attempts a WHERE a.exam_id IN (${ph(examIds.length)}) AND a.status<>'in_progress' AND a.grading_status='graded' AND a.total>0${cls}`).all(...examIds, ...(classId ? [classId] : []));
  const best = new Map();
  for (const a of rows) { const k = a.exam_id + ':' + a.student_id, c = best.get(k); if (!c || a.score / a.total > c.score / c.total) best.set(k, a); }
  return [...best.values()];
}

// Question performance intelligence for a teacher's own published/closed exams (optionally one exam, optionally one class).
async function teacherInsights(userId, { exam_id = null, class_id = null } = {}) {
  const w = ["owner_id=?", "status IN ('published','closed')"], p = [userId]; if (exam_id) { w.push('id=?'); p.push(exam_id); }
  const exams = await db.prepare(`SELECT id,title,pass_mark FROM exams WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT 200`).all(...p);
  const ids = exams.map(e => e.id), title = new Map(exams.map(e => [e.id, e.title]));
  const chosen = await bestAttempts(ids, class_id);
  const out = { rules: `Graded submissions only; each student's best attempt per exam. A question needs at least ${MIN_N} responses to be ranked. Discrimination compares the top 27% of students on that exam with the bottom 27%: a high value means the question separates strong from weak performance; near zero or negative means it may be ambiguous or mis-keyed.`,
    exams: exams.length, results: chosen.length, min_sample: MIN_N, most_missed: [], high_success: [], low_discrimination: [], topics: [], classes: [], students: [] };
  if (!chosen.length) return out;
  // per-attempt question marks
  const byAttempt = new Map(chosen.map(a => [a.id, { ...a, pct: a.score / a.total * 100, q: new Map() }]));
  const aIds = [...byAttempt.keys()];
  for (let i = 0; i < aIds.length; i += 500) {
    const chunk = aIds.slice(i, i + 500);
    for (const g of await db.prepare(`SELECT attempt_id,eq_id,marks FROM grades WHERE attempt_id IN (${ph(chunk.length)})`).all(...chunk)) byAttempt.get(g.attempt_id).q.set(g.eq_id, g.marks);
  }
  const eqs = await db.prepare(`SELECT id,exam_id,pos,stem,topic,type,marks FROM exam_questions WHERE exam_id IN (${ph(ids.length)})`).all(...ids);
  const qs = [], topics = new Map();
  for (const q of eqs) {
    if (!(q.marks > 0)) continue;
    const resp = [...byAttempt.values()].filter(a => a.exam_id === q.exam_id && a.q.has(q.id));
    if (resp.length < MIN_N) continue;
    const got = resp.reduce((s, a) => s + a.q.get(q.id), 0), percent = got / (resp.length * q.marks) * 100;
    const sorted = [...resp].sort((a, b) => b.pct - a.pct), k = Math.max(1, Math.round(sorted.length * 0.27));
    const hi = mean(sorted.slice(0, k).map(a => a.q.get(q.id) / q.marks)), lo = mean(sorted.slice(-k).map(a => a.q.get(q.id) / q.marks));
    const row = { exam_id: q.exam_id, exam: title.get(q.exam_id), n: q.pos + 1, eq_id: q.id, type: q.type, topic: q.topic || '', stem: String(q.stem).replace(/\s+/g, ' ').slice(0, 120), percent: r1(percent), responses: resp.length, discrimination: r1((hi - lo) * 100) / 100 };
    qs.push(row);
    const tk = (q.topic || '').trim().toLowerCase() || '(no topic)', t = topics.get(tk) || { topic: q.topic || '(no topic)', got: 0, max: 0, questions: 0, responses: 0 };
    t.got += got; t.max += resp.length * q.marks; t.questions++; t.responses += resp.length; topics.set(tk, t);
  }
  out.most_missed = [...qs].sort((a, b) => a.percent - b.percent).slice(0, 10);
  out.high_success = qs.filter(q => q.percent >= 90).sort((a, b) => b.percent - a.percent).slice(0, 10);
  out.low_discrimination = qs.filter(q => q.discrimination != null && q.discrimination < 0.15 && q.percent < 90).sort((a, b) => a.discrimination - b.discrimination).slice(0, 10);
  out.topics = [...topics.values()].map(t => ({ topic: t.topic, percent: r1(t.got / t.max * 100), questions: t.questions, responses: t.responses })).sort((a, b) => a.percent - b.percent);
  // class comparison: classes this teacher teaches, over the same exams
  const set = await SET.get(), pm = new Map(exams.map(e => [e.id, P.passMarkFor(e, set)]));
  const classes = await db.prepare("SELECT c.id,c.name,c.section FROM classes c JOIN class_members m ON m.class_id=c.id AND m.user_id=? AND m.role='teacher' WHERE c.archived=0 ORDER BY c.name").all(userId);
  const members = new Map();
  if (classes.length) for (const m of await db.prepare(`SELECT class_id,user_id FROM class_members WHERE role='student' AND class_id IN (${ph(classes.length)})`).all(...classes.map(c => c.id))) (members.get(m.class_id) || members.set(m.class_id, new Set()).get(m.class_id)).add(m.user_id);
  out.classes = classes.map(c => {
    const mine = [...byAttempt.values()].filter(a => members.get(c.id)?.has(a.student_id)), ps = mine.map(a => a.pct);
    return { class_id: c.id, name: c.name + (c.section ? ' ' + c.section : ''), results: mine.length, students: new Set(mine.map(a => a.student_id)).size, average: r1(mean(ps)), pass_rate: mine.length ? r1(mine.filter(a => a.pct >= pm.get(a.exam_id)).length / mine.length * 100) : null };
  }).filter(c => c.results > 0);
  // individual students (who may need support first): average over their best attempts on these exams
  const per = new Map();
  for (const a of byAttempt.values()) { const s = per.get(a.student_id) || { list: [] }; s.list.push(a); per.set(a.student_id, s); }
  const names = per.size ? new Map((await db.prepare(`SELECT id,name,student_number FROM users WHERE id IN (${ph(per.size)})`).all(...per.keys())).map(u => [u.id, u])) : new Map();
  out.students = [...per.entries()].map(([sid, s]) => {
    const list = s.list.sort((x, y) => x.id - y.id), ps = list.map(a => a.pct), u = names.get(sid) || {};
    return { student_id: sid, name: u.name || 'Deleted user', student_number: u.student_number || '', exams: list.length, average: r1(mean(ps)), latest: r1(ps[ps.length - 1]), change: ps.length >= 2 ? r1(ps[ps.length - 1] - ps[0]) : null, below_pass: list.filter(a => a.pct < pm.get(a.exam_id)).length };
  }).sort((a, b) => a.average - b.average).slice(0, 500);
  return out;
}

// A teacher (own exams) or administrator (all exams) looking at one student's results. Graded attempts only.
async function studentReport(viewer, studentId) {
  const own = viewer.role === 'admin' ? '' : ' AND e.owner_id=?';
  const set = await SET.get(), rows = await db.prepare(`SELECT a.id,a.exam_id,a.score,a.total,a.submitted_at,a.released_at,a.grading_status,e.title,e.pass_mark,COALESCE(s.name,'No subject') subject
    FROM attempts a JOIN exams e ON e.id=a.exam_id LEFT JOIN subjects s ON s.id=e.subject_id WHERE a.student_id=? AND a.status<>'in_progress'${own} ORDER BY a.submitted_at DESC LIMIT 300`).all(studentId, ...(own ? [viewer.id] : []));
  return rows.map(a => { const g = a.grading_status === 'graded' && a.total > 0, p = g ? r1(a.score / a.total * 100) : null, pm = P.passMarkFor(a, set); return { attempt_id: a.id, exam_id: a.exam_id, exam: a.title, subject: a.subject, submitted_at: a.submitted_at, released: !!a.released_at, graded: g, score: g ? a.score : null, total: a.total, percent: p, result: g ? P.passFail(a.score, a.total, pm) : null }; });
}

/* ---------------------------------------------------------------- administrator ---------------------------------------------------------------- */
async function adminOverview(now = Date.now()) {
  const set = await SET.get(), tz = set.timezone, n = async (sql, ...a) => Number((await db.prepare(sql).get(...a)).n) || 0;
  const users = await db.prepare("SELECT role, status, COUNT(*) n FROM users WHERE status<>'deleted' GROUP BY role,status").all();
  const count = (role, st) => users.filter(u => u.role === role && (!st || u.status === st)).reduce((s, u) => s + Number(u.n), 0);
  const exams = await db.prepare('SELECT id,status,opens,closes,cancelled_at FROM exams').all();
  const ph_ = e => e.status === 'published' ? (e.opens && now < e.opens ? 'scheduled' : (e.closes && now > e.closes ? 'completed' : 'active')) : e.status === 'closed' || e.status === 'archived' ? 'completed' : e.status;
  const byPhase = exams.reduce((m, e) => { const k = ph_(e); m[k] = (m[k] || 0) + 1; return m; }, {});
  // performance: graded attempts, pass decided by each exam's own pass mark (or the school default)
  const perf = await db.prepare(`SELECT COUNT(*) n, AVG(a.score*100.0/a.total) avg, SUM(CASE WHEN a.score*100.0/a.total >= COALESCE(e.pass_mark, ?) THEN 1 ELSE 0 END) pass
    FROM attempts a JOIN exams e ON e.id=a.exam_id WHERE a.status<>'in_progress' AND a.grading_status='graded' AND a.total>0`).get(set.default_pass_mark);
  const subjects = await db.prepare(`SELECT COALESCE(s.name,'No subject') subject, COUNT(*) n, AVG(a.score*100.0/a.total) avg, SUM(CASE WHEN a.score*100.0/a.total >= COALESCE(e.pass_mark, ?) THEN 1 ELSE 0 END) pass, COUNT(DISTINCT e.id) exams
    FROM attempts a JOIN exams e ON e.id=a.exam_id LEFT JOIN subjects s ON s.id=e.subject_id WHERE a.status<>'in_progress' AND a.grading_status='graded' AND a.total>0 GROUP BY 1 ORDER BY 1`).all(set.default_pass_mark);
  const classes = await db.prepare(`SELECT c.id, c.name, c.section, COUNT(*) n, AVG(a.score*100.0/a.total) avg, SUM(CASE WHEN a.score*100.0/a.total >= COALESCE(e.pass_mark, ?) THEN 1 ELSE 0 END) pass
    FROM attempts a JOIN exams e ON e.id=a.exam_id JOIN exam_classes ec ON ec.exam_id=e.id JOIN classes c ON c.id=ec.class_id
    JOIN class_members m ON m.class_id=c.id AND m.user_id=a.student_id AND m.role='student'
    WHERE a.status<>'in_progress' AND a.grading_status='graded' AND a.total>0 AND c.archived=0 GROUP BY c.id,c.name,c.section ORDER BY avg DESC LIMIT 30`).all(set.default_pass_mark);
  // monthly trend (school time zone), last 12 months
  const trend = await db.prepare(`SELECT to_char(to_timestamp(a.submitted_at/1000.0) AT TIME ZONE ?, 'YYYY-MM') m, COUNT(*) submissions,
      AVG(CASE WHEN a.grading_status='graded' AND a.total>0 THEN a.score*100.0/a.total END) avg
    FROM attempts a WHERE a.status<>'in_progress' AND a.submitted_at >= ? GROUP BY 1 ORDER BY 1`).all(tz, now - 365 * 864e5);
  // activity: audit events per day (school time zone), last 14 days
  const activity = await db.prepare(`SELECT to_char(to_timestamp(ts/1000.0) AT TIME ZONE ?, 'YYYY-MM-DD') d, COUNT(*) n FROM audit WHERE ts >= ? GROUP BY 1 ORDER BY 1`).all(tz, now - 14 * 864e5);
  const recent = await db.prepare('SELECT id,ts,actor_email,action,resource,resource_id FROM audit ORDER BY id DESC LIMIT 12').all();
  // participation in the 8 most recent published/closed exams: entitled students vs students who submitted
  const latest = await db.prepare("SELECT e.id,e.title,e.status,u.name owner FROM exams e JOIN users u ON u.id=e.owner_id WHERE e.status IN ('published','closed') ORDER BY COALESCE(e.published_at,e.updated) DESC LIMIT 8").all();
  const participation = [];
  for (const e of latest) { const s = await E.summary(e.id), sub = await n("SELECT COUNT(DISTINCT student_id) n FROM attempts WHERE exam_id=? AND status<>'in_progress'", e.id); participation.push({ exam_id: e.id, title: e.title, owner: e.owner, eligible: s.eligible, submitted: sub, rate: s.eligible ? r1(sub / s.eligible * 100) : null }); }
  return {
    rules: 'Averages and pass rates use submitted attempts whose grading is complete; pass/fail uses each exam\'s own pass mark (or the school default). Times are in ' + tz + '.',
    users: { students: count('student', 'active'), students_inactive: count('student', 'suspended'), teachers: count('teacher', 'active'), admins: count('admin', 'active'),
      active_7d: await n("SELECT COUNT(*) n FROM users WHERE status='active' AND last_login>=?", now - 7 * 864e5) },
    exams: { total: exams.length, draft: byPhase.draft || 0, scheduled: byPhase.scheduled || 0, active: byPhase.active || 0, completed: byPhase.completed || 0, cancelled: exams.filter(e => e.cancelled_at).length },
    attempts: { in_progress: await n("SELECT COUNT(*) n FROM attempts WHERE status='in_progress'"), submitted: await n("SELECT COUNT(*) n FROM attempts WHERE status<>'in_progress'"),
      grading_backlog: await n("SELECT COUNT(*) n FROM grades WHERE status='pending'"), submitted_7d: await n("SELECT COUNT(*) n FROM attempts WHERE status<>'in_progress' AND submitted_at>=?", now - 7 * 864e5) },
    performance: { results: Number(perf.n) || 0, average: r1(perf.avg), pass_rate: Number(perf.n) ? r1(perf.pass / perf.n * 100) : null },
    subjects: subjects.map(s => ({ subject: s.subject, exams: Number(s.exams), results: Number(s.n), average: r1(s.avg), pass_rate: r1(s.pass / s.n * 100) })),
    classes: classes.map(c => ({ class_id: c.id, name: c.name + (c.section ? ' ' + c.section : ''), results: Number(c.n), average: r1(c.avg), pass_rate: r1(c.pass / c.n * 100) })),
    trend: trend.map(t => ({ month: t.m, submissions: Number(t.submissions), average: r1(t.avg) })),
    activity: activity.map(a => ({ day: a.d, events: Number(a.n) })), recent, participation
  };
}
module.exports = { studentPerformance, teacherInsights, studentReport, adminOverview, bestAttempts, MIN_N };
