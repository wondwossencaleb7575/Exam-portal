'use strict';
// In-app notifications. One row per recipient; links are in-app hash routes only (also enforced by a CHECK constraint).
// Notifications are a courtesy layer: a failure to notify never undoes or blocks the action that caused it (callers use notifySafe).
const { db } = require('./db');
const { log } = require('./log');
const E = require('./enroll');

const KINDS = ['exam_published', 'exam_upcoming', 'exam_cancelled', 'result_released', 'announcement', 'grading', 'system'];
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Insert one notification for each user id (deduplicated). `dedupe` makes a repeat call a no-op for users who already have it.
async function notify(userIds, { kind, title, body = '', link = '', dedupe = null }, now = Date.now()) {
  if (!KINDS.includes(kind)) throw new Error('unknown notification kind');
  const ids = [...new Set((userIds || []).map(Number).filter(n => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return 0;
  if (link && !/^#\/[A-Za-z0-9/_?=&-]*$/.test(link)) link = '';
  const r = await db.prepare(`INSERT INTO notifications(user_id,kind,title,body,link,dedupe,created)
      SELECT u, ?::text, ?::text, ?::text, ?::text, ?::text, ?::bigint FROM unnest(?::bigint[]) AS u
      ON CONFLICT (user_id, dedupe) WHERE dedupe IS NOT NULL DO NOTHING`)
    .run(kind, clip(title, 160) || 'Notification', clip(body, 1000), link, dedupe, now, ids);
  return r.changes;
}
const notifySafe = async (...a) => { try { return await notify(...a); } catch (e) { log('error', 'notification failed', { err: e.message }); return 0; } };

// Active students who may take an exam (direct enrollment or an assigned class).
const studentsOfExam = async examId => (await db.prepare(`SELECT u.id FROM users u WHERE u.role='student' AND u.status='active' AND ${E.ACCESS_U}`).all(examId, examId)).map(r => r.id);
const AUDIENCE = { all: "role IN ('admin','teacher','student')", students: "role='student'", teachers: "role='teacher'", staff: "role IN ('admin','teacher')" };
const audienceIds = async audience => (await db.prepare(`SELECT id FROM users WHERE status='active' AND ${AUDIENCE[audience]}`).all()).map(r => r.id);

// "Upcoming exam" reminders are created lazily when a student opens their notifications or dashboard: no scheduler is needed
// (serverless hosts have none), and each exam is announced at most once per student (dedupe key).
async function upcomingFor(studentId, now = Date.now()) {
  const rows = await db.prepare(`SELECT e.id,e.title,e.opens FROM exams e WHERE e.status='published' AND e.opens IS NOT NULL AND e.opens>?2 AND e.opens<=?3
      AND (EXISTS(SELECT 1 FROM exam_students es WHERE es.exam_id=e.id AND es.student_id=?1) OR EXISTS(SELECT 1 FROM exam_classes ec JOIN class_members m ON m.class_id=ec.class_id AND m.role='student' WHERE ec.exam_id=e.id AND m.user_id=?1))`).all(studentId, now, now + 48 * 3600e3);
  let n = 0;
  for (const e of rows) n += await notify([studentId], { kind: 'exam_upcoming', title: `Upcoming: ${e.title}`, body: 'This exam opens soon. Check the time and read the instructions beforehand.', link: `#/s/exam/${e.id}`, dedupe: `upcoming:${e.id}:${e.opens}` }, now);
  return n;
}
module.exports = { notify, notifySafe, studentsOfExam, audienceIds, upcomingFor, KINDS, AUDIENCE };
