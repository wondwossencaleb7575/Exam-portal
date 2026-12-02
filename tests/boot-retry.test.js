'use strict';
// Regression test for the production outage of 2026-12-02: a start-up check that failed ONCE (database briefly unavailable while an
// instance started) was cached for the life of the process, so every API request answered 503 although the database was fine again.
const test = require('node:test'), assert = require('node:assert/strict');
const adminQuery = require('./helpers/admin-db');
Object.assign(process.env, { ADMIN_EMAIL: 'admin@t.local', ADMIN_PASSWORD: 'Admin-Pass-12345', OTP_LOGIN_MODE: 'off', BOOT_RETRY_MS: '1000' });
let srv;
test.after(async () => { srv?.closeAllConnections(); srv?.close(); await require('../lib/db').close(); });

test('a failed start-up check is retried: the server recovers on its own once the database is back', async () => {
  await adminQuery('ALTER TABLE eagle.schema_migrations RENAME TO schema_migrations_hidden'); // the start-up check now fails
  try {
    const { start } = require('../server'); srv = start(0);
    const base = `http://localhost:${srv.address().port}`, settings = () => fetch(base + '/api/settings').then(r => r.status);
    assert.equal(await settings(), 503, 'while the database is not ready the API says so');
    await new Promise(r => setTimeout(r, 300));
    assert.equal(await settings(), 503, 'still unavailable, and no retry storm inside the retry interval');
    await adminQuery('ALTER TABLE eagle.schema_migrations_hidden RENAME TO schema_migrations'); // the database is fine again
    let status = 0;
    for (let i = 0; i < 40 && status !== 200; i++) { await new Promise(r => setTimeout(r, 150)); status = await settings(); }
    assert.equal(status, 200, 'the same process recovers without a restart');
    const me = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle' }, body: JSON.stringify({ email: 'admin@t.local', password: 'Admin-Pass-12345' }) });
    assert.equal(me.status, 200, 'and people can sign in');
  } finally { await adminQuery('ALTER TABLE IF EXISTS eagle.schema_migrations_hidden RENAME TO schema_migrations').catch(() => {}); }
});
