'use strict';
// Academic structure: academic years and subjects. Everyone signed in as staff can READ them (for forms and filters); only administrators change them.
// Nothing here ever deletes: years and subjects are archived, so historical exams keep their year and subject forever.
const express = require('express');
const { db, tx, uniqueViolation } = require('../lib/db');
const A = require('../lib/auth');
const { wrap, fail, notFound, conflict, idOf, text } = require('../lib/http');
const { audit } = require('../lib/audit');
const r = express.Router();
r.use(A.requireAuth({ roles: ['admin', 'teacher'] }));
const admin = A.requireAuth({ roles: ['admin'] });
const day = (v, label) => { if (v == null || v === '') return null; const s = String(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) fail(`${label} must be a date (YYYY-MM-DD).`); return s; };
const yearRow = async id => { const y = await db.prepare('SELECT * FROM academic_years WHERE id=?').get(id); if (!y) notFound(); return y; };

r.get('/', wrap(async (req, res) => res.json({
  years: await db.prepare(`SELECT y.id,y.name,y.starts_on,y.ends_on,y.is_current,y.archived,
      (SELECT COUNT(*) FROM classes c WHERE c.academic_year_id=y.id) classes,
      (SELECT COUNT(DISTINCT m.user_id) FROM classes c JOIN class_members m ON m.class_id=c.id AND m.role='student' WHERE c.academic_year_id=y.id) students
    FROM academic_years y ORDER BY y.archived, y.name DESC`).all(),
  subjects: await db.prepare(`SELECT s.id,s.name,s.code,s.archived,(SELECT COUNT(*) FROM classes c WHERE c.subject_id=s.id) classes,(SELECT COUNT(*) FROM exams e WHERE e.subject_id=s.id) exams,
      (SELECT COUNT(*) FROM questions q WHERE q.subject_id=s.id AND q.archived=0) questions FROM subjects s ORDER BY s.archived, s.name`).all()
})));
r.post('/years', admin, wrap(async (req, res) => {
  const name = text(req.body.name, 20, { min: 1, label: 'Year name' }), s = day(req.body.starts_on, 'Start'), e = day(req.body.ends_on, 'End');
  if (s && e && e <= s) fail('The end date must be after the start date.');
  try { const id = (await db.prepare('INSERT INTO academic_years(name,starts_on,ends_on,created) VALUES(?,?,?,?) RETURNING id').run(name, s, e, Date.now())).lastInsertRowid; await audit(req.user, 'year.create', 'academic_year', id, { name }); res.json({ id }); }
  catch (x) { if (uniqueViolation(x)) conflict('That academic year already exists.'); throw x; }
}));
r.patch('/years/:id', admin, wrap(async (req, res) => {
  const y = await yearRow(idOf(req.params.id)), b = req.body || {};
  const name = b.name !== undefined ? text(b.name, 20, { min: 1, label: 'Year name' }) : y.name;
  const s = b.starts_on !== undefined ? day(b.starts_on, 'Start') : y.starts_on, e = b.ends_on !== undefined ? day(b.ends_on, 'End') : y.ends_on;
  if (s && e && e <= s) fail('The end date must be after the start date.');
  const archived = b.archived !== undefined ? (b.archived ? 1 : 0) : y.archived; if (archived && y.is_current) conflict('Make another year current before archiving this one.');
  try { await db.prepare('UPDATE academic_years SET name=?,starts_on=?,ends_on=?,archived=? WHERE id=?').run(name, s, e, archived, y.id); } catch (x) { if (uniqueViolation(x)) conflict('That academic year already exists.'); throw x; }
  await audit(req.user, 'year.update', 'academic_year', y.id, { name, archived: !!archived }); res.json({ ok: true });
}));
// Exactly one current year (a partial unique index enforces it too). The current year is the default for new classes.
r.post('/years/:id/current', admin, wrap(async (req, res) => {
  const y = await yearRow(idOf(req.params.id)); if (y.archived) conflict('An archived year cannot be current.');
  await tx(async () => { await db.prepare('UPDATE academic_years SET is_current=0 WHERE is_current=1').run(); await db.prepare('UPDATE academic_years SET is_current=1 WHERE id=?').run(y.id); });
  await audit(req.user, 'year.current', 'academic_year', y.id, { name: y.name }); res.json({ ok: true });
}));
r.post('/subjects', admin, wrap(async (req, res) => {
  const name = text(req.body.name, 60, { min: 1, label: 'Subject name' }), code = text(req.body.code, 12) || null;
  try { const id = (await db.prepare('INSERT INTO subjects(name) VALUES(?) RETURNING id').run(name)).lastInsertRowid; if (code) await db.prepare('UPDATE subjects SET code=? WHERE id=?').run(code, id); await audit(req.user, 'subject.create', 'subject', id, { name }); res.json({ id }); }
  catch (x) { if (uniqueViolation(x)) conflict('That subject already exists.'); throw x; }
}));
r.patch('/subjects/:id', admin, wrap(async (req, res) => {
  const s = await db.prepare('SELECT * FROM subjects WHERE id=?').get(idOf(req.params.id)); if (!s) notFound(); const b = req.body || {};
  const name = b.name !== undefined ? text(b.name, 60, { min: 1, label: 'Subject name' }) : s.name, code = b.code !== undefined ? (text(b.code, 12) || null) : s.code, archived = b.archived !== undefined ? (b.archived ? 1 : 0) : s.archived;
  try { await db.prepare('UPDATE subjects SET name=?,code=?,archived=? WHERE id=?').run(name, code, archived, s.id); } catch (x) { if (uniqueViolation(x)) conflict('That subject already exists.'); throw x; }
  await audit(req.user, 'subject.update', 'subject', s.id, { from: s.name, to: name, archived: !!archived }); res.json({ ok: true });
}));
module.exports = r;
