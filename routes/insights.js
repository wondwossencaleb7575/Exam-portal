'use strict';
// Teacher question-performance intelligence and per-student reports. Teachers: their own exams and classes only. Administrators: student reports for anyone.
const express = require('express');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const { wrap, notFound, idOf } = require('../lib/http');
const { audit } = require('../lib/audit');
const INS = require('../lib/insights');
const S = require('../lib/students');
const SET = require('../lib/settings');
const PDF = require('../lib/pdf');
const r = express.Router();
const teacher = A.requireAuth({ roles: ['teacher'] });
const n = v => Number(v) > 0 ? Number(v) : null;
async function filters(req) {
  const f = { exam_id: n(req.query.exam_id), class_id: n(req.query.class_id) };
  if (f.exam_id && !await db.prepare('SELECT 1 FROM exams WHERE id=? AND owner_id=?').get(f.exam_id, req.user.id)) notFound('Exam not found.');
  if (f.class_id && !await db.prepare("SELECT 1 FROM class_members WHERE class_id=? AND user_id=? AND role='teacher'").get(f.class_id, req.user.id)) notFound('Class not found.');
  return f;
}
r.get('/', teacher, wrap(async (req, res) => res.json({ ...await INS.teacherInsights(req.user.id, await filters(req)),
  facets: { exams: await db.prepare("SELECT id,title FROM exams WHERE owner_id=? AND status IN ('published','closed') ORDER BY id DESC LIMIT 200").all(req.user.id),
    classes: await db.prepare("SELECT c.id,c.name,c.section FROM classes c JOIN class_members m ON m.class_id=c.id AND m.user_id=? AND m.role='teacher' WHERE c.archived=0 ORDER BY c.name").all(req.user.id) } })));
r.get('/report.pdf', teacher, A.requirePerm('export_data'), wrap(async (req, res) => {
  const f = await filters(req), x = await INS.teacherInsights(req.user.id, f), set = await SET.get();
  await audit(req.user, 'insights.export_pdf', 'exam', f.exam_id, { class_id: f.class_id });
  PDF.send(res, 'question-insights', PDF.build({ title: 'Question performance report', subtitle: `${set.school_name} · ${req.user.name}`,
    meta: [['Scope', f.exam_id ? (await db.prepare('SELECT title FROM exams WHERE id=?').get(f.exam_id)).title : 'All my published and closed exams'], ['Class', f.class_id ? (await db.prepare('SELECT name FROM classes WHERE id=?').get(f.class_id)).name : 'All students'], ['Results counted', String(x.results)], ['Generated', PDF.when(Date.now(), set.timezone)]],
    sections: [{ heading: 'How these figures are calculated', text: x.rules }],
    bars: x.topics.length ? [{ title: 'Topics (percent of marks earned)', max: 100, items: x.topics.slice(0, 15).map(t => ({ label: t.topic, value: t.percent, suffix: '%' })) }] : [],
    tables: [{ title: 'Most frequently missed questions', head: ['Exam', 'Q', 'Topic', 'Correct %', 'Responses', 'Question'], widths: [110, 28, 70, 55, 55, 200], rows: x.most_missed.map(q => [q.exam, String(q.n), q.topic, String(q.percent), String(q.responses), q.stem]), empty: `No question has ${x.min_sample} or more graded responses yet.` },
      { title: 'Unusually high success (90% or more)', head: ['Exam', 'Q', 'Topic', 'Correct %', 'Responses'], widths: [160, 30, 110, 60, 60], rows: x.high_success.map(q => [q.exam, String(q.n), q.topic, String(q.percent), String(q.responses)]) },
      { title: 'Class comparison', head: ['Class', 'Students', 'Results', 'Average %', 'Pass rate %'], widths: [170, 60, 60, 70, 70], rows: x.classes.map(c => [c.name, String(c.students), String(c.results), String(c.average ?? '-'), String(c.pass_rate ?? '-')]) }],
    footer: `${set.product_name} · confidential: student performance data` }));
}));
// One student's results. Teacher: only a student in one of their classes, and only their own exams. Admin: any student, all exams.
r.get('/students/:id', A.requireAuth({ roles: ['teacher', 'admin'] }), wrap(async (req, res) => {
  const id = idOf(req.params.id); if (!await S.inScope(req.user, id)) notFound();
  const u = await db.prepare('SELECT id,name,email,student_number,status FROM users WHERE id=?').get(id);
  res.json({ student: u, results: await INS.studentReport(req.user, id) });
}));
module.exports = r;
