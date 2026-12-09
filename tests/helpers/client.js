'use strict';
// Shared HTTP client for the security test suites: one cookie jar per client, the CSRF header the real front end sends, JSON in and out.
const assert = require('node:assert/strict');
module.exports = function clients(base) {
  function client() {
    let cookie = '';
    const call = async (method, url, body, headers = {}) => {
      const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('sid=')) cookie = sc.split(';')[0] === 'sid=' ? '' : sc.split(';')[0];
      const ct = r.headers.get('content-type') || '';
      const data = ct.includes('json') ? await r.json() : ct.includes('pdf') ? Buffer.from(await r.arrayBuffer()) : await r.text();
      return { status: r.status, data, headers: r.headers };
    };
    return { get: (u, h) => call('GET', u, undefined, h), post: (u, b, h) => call('POST', u, b || {}, h), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u, b) => call('DELETE', u, b),
      get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
  }
  const ok = (r, s = 200) => { assert.equal(r.status, s, JSON.stringify(r.data).slice(0, 400)); return r.data; };
  async function login(email, pw, next) { const c = client(); ok(await c.post('/api/auth/login', { email, password: pw })); if (next) ok(await c.post('/api/auth/change-password', { current: pw, next })); return c; }
  return { client, ok, login };
};
