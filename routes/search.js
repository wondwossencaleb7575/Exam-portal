'use strict';
// Global search (the command palette). Strictly role-scoped: it can only ever return what the same user could open from the menus.
const express = require('express');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const { wrap } = require('../lib/http');
const S = require('../lib/students');
const r = express.Router();
r.use(A.requireAuth());
r.get('/', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60), u = req.user, out = [];
  if (q.length < 2) return res.json({ items: [] });
  const l = `%${S.likeEsc(q)}%`, L = 6;
  if (u.role === 'admin') {
    for (const x of await db.prepare("SELECT id,name,email,role FROM users WHERE status<>'deleted' AND (name ILIKE ? ESCAPE '\\' OR email ILIKE ? ESCAPE '\\' OR COALESCE(student_number,'') ILIKE ? ESCAPE '\\') ORDER BY lower(name) LIMIT ?").all(l, l, l, L)) out.push({ type: 'user', title: x.name, sub: `${x.role} · ${x.email}`, link: `#/a/users/${x.id}` });
    for (const x of await db.prepare("SELECT e.id,e.title,e.status,u.name o FROM exams e JOIN users u ON u.id=e.owner_id WHERE e.title ILIKE ? ESCAPE '\\' ORDER BY e.updated DESC LIMIT ?").all(l, L)) out.push({ type: 'exam', title: x.title, sub: `${x.status} · ${x.o}`, link: `#/a/exams/${x.id}` });
    for (const x of await db.prepare("SELECT id,name,section,academic_year FROM classes WHERE name ILIKE ? ESCAPE '\\' ORDER BY archived,name LIMIT ?").all(l, L)) out.push({ type: 'class', title: x.name + (x.section ? ' ' + x.section : ''), sub: x.academic_year || 'Class', link: `#/a/classes/${x.id}` });
  } else if (u.role === 'teacher') {
    for (const x of await db.prepare("SELECT id,title,status FROM exams WHERE owner_id=? AND title ILIKE ? ESCAPE '\\' ORDER BY updated DESC LIMIT ?").all(u.id, l, L)) out.push({ type: 'exam', title: x.title, sub: x.status, link: `#/t/exam/${x.id}` });
    for (const x of await db.prepare("SELECT id,stem,topic FROM questions WHERE owner_id=? AND archived=0 AND (stem ILIKE ? ESCAPE '\\' OR topic ILIKE ? ESCAPE '\\') ORDER BY updated DESC LIMIT ?").all(u.id, l, l, L)) out.push({ type: 'question', title: String(x.stem).replace(/\s+/g, ' ').slice(0, 80), sub: x.topic || 'Question', link: `#/t/bank/${x.id}` });
    const list = await S.list(u, S.readFilters({ q }), { size: L, offset: 0 });
    for (const x of list.items) out.push({ type: 'student', title: x.name, sub: x.student_number || x.email, link: `#/t/students?open=${x.id}` });
    for (const x of await db.prepare("SELECT c.id,c.name,c.section FROM classes c JOIN class_members m ON m.class_id=c.id AND m.user_id=? AND m.role='teacher' WHERE c.name ILIKE ? ESCAPE '\\' LIMIT ?").all(u.id, l, L)) out.push({ type: 'class', title: x.name + (x.section ? ' ' + x.section : ''), sub: 'Class', link: `#/t/classes/${x.id}` });
  } else {
    for (const x of await db.prepare(`SELECT e.id,e.title FROM exams e WHERE e.status IN ('published','closed') AND e.title ILIKE ? ESCAPE '\\' AND (EXISTS(SELECT 1 FROM exam_students es WHERE es.exam_id=e.id AND es.student_id=?) OR EXISTS(SELECT 1 FROM exam_classes ec JOIN class_members m ON m.class_id=ec.class_id AND m.role='student' WHERE ec.exam_id=e.id AND m.user_id=?)) LIMIT ?`).all(l, u.id, u.id, L)) out.push({ type: 'exam', title: x.title, sub: 'Exam', link: `#/s/exam/${x.id}` });
  }
  res.json({ items: out });
}));
module.exports = r;
