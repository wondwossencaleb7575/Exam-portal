'use strict';
// Notification center + announcements. Every user sees ONLY their own notifications (the user id always comes from the session).
const express = require('express');
const { db } = require('../lib/db');
const A = require('../lib/auth');
const { wrap, fail, notFound, idOf, paging, text } = require('../lib/http');
const { audit } = require('../lib/audit');
const N = require('../lib/notify');
const r = express.Router();
r.use(A.requireAuth());

r.get('/', wrap(async (req, res) => {
  if (req.user.role === 'student') await N.upcomingFor(req.user.id).catch(() => {});
  const { page, size, offset } = paging(req, 20, 50), unread = req.query.unread === '1';
  const w = `user_id=?${unread ? ' AND read_at IS NULL' : ''}`;
  res.json({ page, size, total: (await db.prepare(`SELECT COUNT(*) n FROM notifications WHERE ${w}`).get(req.user.id)).n,
    unread: (await db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(req.user.id)).n,
    items: await db.prepare(`SELECT id,kind,title,body,link,created,read_at FROM notifications WHERE ${w} ORDER BY created DESC, id DESC LIMIT ? OFFSET ?`).all(req.user.id, size, offset) });
}));
r.get('/count', wrap(async (req, res) => res.json({ unread: (await db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(req.user.id)).n })));
r.post('/read-all', wrap(async (req, res) => res.json({ updated: (await db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(Date.now(), req.user.id)).changes })));
r.post('/:id/read', wrap(async (req, res) => {
  const n = await db.prepare('UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE id=? AND user_id=?').run(Date.now(), idOf(req.params.id), req.user.id);
  if (!n.changes) notFound(); res.json({ ok: true });
}));
r.delete('/:id', wrap(async (req, res) => { const n = await db.prepare('DELETE FROM notifications WHERE id=? AND user_id=?').run(idOf(req.params.id), req.user.id); if (!n.changes) notFound(); res.json({ ok: true }); }));

// ---- announcements: administrators write, everyone in the audience reads ----
const VISIBLE = { student: ['all', 'students'], teacher: ['all', 'teachers', 'staff'], admin: ['all', 'teachers', 'staff', 'students'] };
r.get('/announcements', wrap(async (req, res) => {
  const { page, size, offset } = paging(req, 10, 50), aud = VISIBLE[req.user.role];
  res.json({ page, size, total: (await db.prepare('SELECT COUNT(*) n FROM announcements WHERE audience = ANY(?::text[])').get(aud)).n,
    items: await db.prepare(`SELECT a.id,a.audience,a.title,a.body,a.created,${req.user.role === 'admin' ? 'a.recipients,' : ''}COALESCE(u.name,'Administrator') author FROM announcements a LEFT JOIN users u ON u.id=a.author_id WHERE a.audience = ANY(?::text[]) ORDER BY a.created DESC LIMIT ? OFFSET ?`).all(aud, size, offset) });
}));
r.post('/announcements', A.requireAuth({ roles: ['admin'] }), wrap(async (req, res) => {
  const audience = Object.keys(N.AUDIENCE).includes(req.body.audience) ? req.body.audience : fail('Choose who should receive the announcement.');
  const title = text(req.body.title, 160, { min: 3, label: 'Title' }), body = text(req.body.body, 4000, { min: 3, label: 'Message' });
  const ids = await N.audienceIds(audience), now = Date.now();
  const id = (await db.prepare('INSERT INTO announcements(author_id,audience,title,body,created,recipients) VALUES(?,?,?,?,?,?) RETURNING id').run(req.user.id, audience, title, body, now, ids.length)).lastInsertRowid;
  await N.notify(ids, { kind: 'announcement', title, body: body.slice(0, 300), link: '#/announcements', dedupe: `announcement:${id}` }, now);
  await audit(req.user, 'announcement.create', 'announcement', id, { audience, recipients: ids.length, title });
  res.json({ id, recipients: ids.length });
}));
module.exports = r;
