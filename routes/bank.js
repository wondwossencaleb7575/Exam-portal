const express = require('express');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const { wrap, fail, notFound, idOf, paging } = require('../lib/http');
const { cleanQuestion } = require('../lib/validate');
const { audit } = require('../lib/audit');
const CSV = require('../lib/csv');
const QI = require('../lib/questionImport');
const r = express.Router();
r.use(A.requireAuth({ roles: ['teacher'] }));
const parse = q => ({ ...q, options: JSON.parse(q.options), key: JSON.parse(q.key), settings: JSON.parse(q.settings) });
const mine = async req => { const q = await db.prepare('SELECT * FROM questions WHERE id=? AND owner_id=?').get(idOf(req.params.id), req.user.id); if (!q) notFound(); return q; };
async function save(id, req, c) {
  const sid = req.body.subject_id ? Number(req.body.subject_id) : null, j = JSON.stringify, now = Date.now();
  if (sid && !await db.prepare('SELECT 1 FROM subjects WHERE id=?').get(sid)) fail('Unknown subject.');
  if (id) await db.prepare('UPDATE questions SET subject_id=?,type=?,stem=?,options=?,key=?,settings=?,marks=?,topic=?,difficulty=?,explanation=?,image_id=?,category=?,version=version+1,updated=? WHERE id=?')
    .run(sid, c.type, c.stem, j(c.options), j(c.key), j(c.settings), c.marks, c.topic, c.difficulty, c.explanation, c.image_id, c.category || '', now, id);
  else id = (await db.prepare('INSERT INTO questions(owner_id,subject_id,type,stem,options,key,settings,marks,topic,difficulty,explanation,image_id,category,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id')
    .run(req.user.id, sid, c.type, c.stem, j(c.options), j(c.key), j(c.settings), c.marks, c.topic, c.difficulty, c.explanation, c.image_id, c.category || '', now, now)).lastInsertRowid;
  return id;
}
// Filters shared by the list and the CSV export, so the file contains exactly what the screen shows.
function where(req) {
  const f = ['owner_id=?', req.query.archived === '1' ? 'archived=1' : 'archived=0'], p = [req.user.id];
  if (req.query.q) { f.push('(stem ILIKE ? OR topic ILIKE ? OR category ILIKE ?)'); p.push(`%${req.query.q}%`, `%${req.query.q}%`, `%${req.query.q}%`); }
  for (const k of ['topic', 'difficulty', 'type', 'category']) if (req.query[k]) { f.push(`${k}=?`); p.push(String(req.query[k])); }
  if (Number(req.query.subject_id)) { f.push('subject_id=?'); p.push(Number(req.query.subject_id)); }
  return { w: f.join(' AND '), p };
}
r.get('/export.csv', A.requirePerm('export_data'), wrap(async (req, res) => {
  const { w, p } = where(req), subj = new Map((await db.prepare('SELECT id,name FROM subjects').all()).map(s => [s.id, s.name]));
  const rows = (await db.prepare(`SELECT * FROM questions WHERE ${w} ORDER BY id LIMIT 5000`).all(...p)).map(parse);
  await audit(req.user, 'question.export', 'question', null, { rows: rows.length });
  await CSV.sendCsv(res, 'question-bank', QI.COLUMNS, rows.map(q => QI.exportRow(q, subj.get(q.subject_id))));
}));
r.get('/', wrap(async (req, res) => {
  const { page, size, offset } = paging(req, 20), { w, p } = where(req);
  res.json({ total: (await db.prepare(`SELECT COUNT(*) n FROM questions WHERE ${w}`).get(...p)).n, page, size,
    items: (await db.prepare(`SELECT * FROM questions WHERE ${w} ORDER BY updated DESC LIMIT ? OFFSET ?`).all(...p, size, offset)).map(parse),
    topics: (await db.prepare("SELECT DISTINCT topic FROM questions WHERE owner_id=? AND archived=0 AND topic!='' ORDER BY topic").all(req.user.id)).map(x => x.topic),
    categories: (await db.prepare("SELECT DISTINCT category FROM questions WHERE owner_id=? AND archived=0 AND category!='' ORDER BY category").all(req.user.id)).map(x => x.category),
    archived_count: (await db.prepare('SELECT COUNT(*) n FROM questions WHERE owner_id=? AND archived=1').get(req.user.id)).n,
    // how often each question has been used in an exam (helps teachers avoid repeating the same paper)
    usage: Object.fromEntries((await db.prepare('SELECT source_qid id, COUNT(DISTINCT exam_id) n FROM exam_questions WHERE source_qid IN (SELECT id FROM questions WHERE owner_id=?) GROUP BY source_qid').all(req.user.id)).map(x => [x.id, x.n])) });
}));
// ---- CSV import (teachers, own bank only). These routes MUST stay above '/:id'. Ownership comes from the session, never from the file or the request body. ----
r.get('/import/template.csv', wrap(async (req, res) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="questions-template.csv"' }).send(await QI.template())));
const csvText = req => { if (typeof req.body.csv !== 'string') fail('Choose a CSV file first.'); return req.body.csv; };
r.post('/import/preview', wrap(async (req, res) => res.json(await CSV.guard(async () => await QI.plan(req.user, csvText(req))))));
r.post('/import/commit', wrap(async (req, res) => res.json(await CSV.guard(async () => await QI.run(req.user, csvText(req), req.body.digest)))));
r.get('/:id', wrap(async (req, res) => res.json(parse(await mine(req)))));
r.post('/', wrap(async (req, res) => { const id = await save(null, req, await cleanQuestion(req.body, { ownerId: req.user.id })); await audit(req.user, 'question.create', 'question', id); res.json({ id }); }));
r.put('/:id', wrap(async (req, res) => { const q = await mine(req); await save(q.id, req, await cleanQuestion(req.body, { ownerId: req.user.id })); await audit(req.user, 'question.update', 'question', q.id); res.json({ ok: true }); }));
r.post('/:id/duplicate', wrap(async (req, res) => {
  const q = parse(await mine(req)); const id = await save(null, { user: req.user, body: { subject_id: q.subject_id } }, { ...q, stem: q.stem });
  await audit(req.user, 'question.duplicate', 'question', id, { from: q.id }); res.json({ id });
}));
r.post('/:id/restore', wrap(async (req, res) => { const q = await mine(req); await db.prepare('UPDATE questions SET archived=0 WHERE id=?').run(q.id); await audit(req.user, 'question.restore', 'question', q.id); res.json({ ok: true }); }));
r.delete('/:id', wrap(async (req, res) => { const q = await mine(req); await db.prepare('UPDATE questions SET archived=1 WHERE id=?').run(q.id); await audit(req.user, 'question.archive', 'question', q.id); res.json({ ok: true }); }));
module.exports = r;
