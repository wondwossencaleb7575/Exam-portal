// Security headers (CSP, HSTS, COEP/COOP/CORP): the one definition in lib/securityHeaders.js is strict, server.js really sends it on every
// kind of response, and vercel.json (which Vercel applies to the static files it serves itself) carries exactly the same values.
// The browser side (every page, every role, zero CSP violations, cross-origin isolation) is tests/e2e/headers-sweep.e2e.js.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const SH = require('../lib/securityHeaders');
const { start } = require('../server');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const ROOT = path.join(__dirname, '..');
const dir = Object.fromEntries(SH.CSP.split(';').map(d => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

test('CSP is strict: nothing inline, nothing third-party, no wildcards', () => {
  assert.deepEqual(dir['default-src'], ["'none'"]);
  for (const k of ['script-src', 'style-src', 'font-src', 'connect-src', 'form-action']) assert.deepEqual(dir[k], ["'self'"], k);
  assert.deepEqual(dir['img-src'], ["'self'", 'data:'], 'data: only for images (one inline SVG icon in style.css, image previews)');
  for (const k of ['object-src', 'frame-src', 'frame-ancestors', 'base-uri']) assert.deepEqual(dir[k], ["'none'"], k);
  assert.doesNotMatch(SH.CSP, /unsafe-|\*|https?:|blob:|'strict-dynamic'/, 'no unsafe-*, wildcard, scheme or blob source');
  assert.ok(!SH.CSP.includes('report-uri'), 'no reporting endpoint configured (nothing leaves the site)');
});

test('HSTS: one year, subdomains, preload-eligible format (submission is a separate, manual decision)', () => {
  const m = /^max-age=(\d+); includeSubDomains; preload$/.exec(SH.HSTS); assert.ok(m, SH.HSTS); assert.ok(Number(m[1]) >= 31536000);
});

test('vercel.json sends exactly the same headers as the Express server', () => {
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')), block = v.headers.find(h => h.source === '/((?!api/).*)');
  assert.ok(block, 'catch-all static header block');
  const got = Object.fromEntries(block.headers.map(h => [h.key, h.value]));
  assert.deepEqual(got, { ...SH.HEADERS, 'Strict-Transport-Security': SH.HSTS });
  for (const b of v.headers.filter(h => h !== block)) for (const h of b.headers) assert.ok(!/security|cross-origin|frame|content-type-options/i.test(h.key), `${b.source} must not override ${h.key}`);
});

test('the server sends every header on pages, static files, maths assets and the API; HSTS only in production', async () => {
  for (const u of ['/', '/index.html', '/core.js', '/style.css', '/noscript.css', '/katex/katex.min.css', '/api/health', '/api/auth/me']) {
    const r = await fetch(base + u);
    for (const [k, v] of Object.entries(SH.HEADERS)) assert.equal(r.headers.get(k), v, `${u} ${k}`);
    assert.equal(r.headers.get('strict-transport-security'), null, `${u}: no HSTS over local http`);
  }
  const was = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  try { assert.equal((await fetch(base + '/')).headers.get('strict-transport-security'), SH.HSTS); } finally { process.env.NODE_ENV = was; if (was === undefined) delete process.env.NODE_ENV; }
});

test('every script and stylesheet index.html loads is same-origin (no SRI needed today; npm run check enforces SRI if that ever changes)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8'), urls = [...html.matchAll(/<(?:script|link)\b[^>]*\s(?:src|href)="([^"]+)"/gi)].map(m => m[1]);
  assert.ok(urls.length >= 10); for (const u of urls) assert.match(u, /^\/[^/]/, u);
});
