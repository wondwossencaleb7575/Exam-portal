'use strict';
// Security suite 6: database enforcement (RLS, grants) for what this audit added, complementing tests/migrations-security.test.js.
// The application role may refresh a session's last_seen and nothing else about a session; the Supabase API roles still reach nothing.
const test = require('node:test'), assert = require('node:assert/strict');
const { Client } = require('pg');
const adminQuery = require('./helpers/admin-db');
const { db } = require('../lib/db'); // connects as the least-privilege application role "eagle_app"
test.after(async () => { await require('../lib/db').close(); });
const API_ROLES = ['anon', 'authenticated', 'service_role'];
async function as(role, sql, params = []) { const c = new Client({ connectionString: process.env.TEST_ADMIN_DATABASE_URL }); await c.connect(); try { await c.query('BEGIN'); await c.query(`SET LOCAL ROLE ${role}`); return await c.query(sql, params); } finally { try { await c.query('ROLLBACK'); } catch {} await c.end(); } }

test('the security-hardening migration is applied and registered', async () => {
  assert.ok((await adminQuery("SELECT 1 FROM schema_migrations WHERE version='20261209000000'")).rows.length);
  const col = (await adminQuery("SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema='eagle' AND table_name='sessions' AND column_name='last_seen'")).rows[0];
  assert.deepEqual(col, { data_type: 'bigint', is_nullable: 'YES' });
});

test('eagle_app: may update sessions.last_seen ONLY (not who owns a session or when it expires)', async () => {
  const u = (await adminQuery("INSERT INTO users(email,name,role,pw_hash,created) VALUES('rls@sec.test.local','R','teacher','x',1) RETURNING id")).rows[0].id;
  await adminQuery('INSERT INTO sessions(token_hash,user_id,created,expires,last_seen) VALUES($1,$2,1,$3,1)', ['rls-token', u, Date.now() + 1e6]);
  assert.equal((await db.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=?').run(Date.now(), 'rls-token')).changes, 1);
  for (const sql of ["UPDATE sessions SET expires=9999999999999 WHERE token_hash='rls-token'", "UPDATE sessions SET user_id=1 WHERE token_hash='rls-token'", "UPDATE sessions SET token_hash='x' WHERE token_hash='rls-token'"])
    await assert.rejects(() => db.exec(sql), /permission denied/, sql);
  for (const priv of ['UPDATE', 'TRUNCATE']) assert.equal((await adminQuery("SELECT has_table_privilege('eagle_app','eagle.sessions',$1) p", [priv])).rows[0].p, false, 'no table-wide ' + priv);
});

test('Supabase API roles: still no access at all to sessions, users, audit or login_failures (RLS + no grants)', async () => {
  for (const role of API_ROLES) for (const t of ['sessions', 'users', 'audit', 'login_failures', 'attempts', 'answers'])
    await assert.rejects(() => as(role, `SELECT * FROM eagle.${t} LIMIT 1`), /permission denied/, `${role} → ${t}`);
  const rls = (await adminQuery("SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='eagle' AND c.relkind='r' AND NOT c.relrowsecurity")).rows;
  assert.deepEqual(rls, [], 'RLS is on for every table');
  const pol = (await adminQuery("SELECT DISTINCT unnest(roles)::text r FROM pg_policies WHERE schemaname='eagle'")).rows.map(r => r.r);
  assert.deepEqual(pol, ['eagle_app'], 'the only policies name the application role');
});

test('the audit trail is append-only for the application (sign-in records cannot be erased by the app role)', async () => {
  for (const sql of ['DELETE FROM audit', "UPDATE audit SET action='x'", 'TRUNCATE audit']) await assert.rejects(() => db.exec(sql), /permission denied/, sql);
});
