// Regression tests for the external scan findings of 2026-12-09 (ZAP, OpenVAS, HostedScan, SSLyze, Nmap).
// Each test names the finding it covers; the finding-to-fix table is docs/security/SCAN_REMEDIATION_REPORT.md.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const SH = require('../lib/securityHeaders');
const { start } = require('../server');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const ROOT = path.join(__dirname, '..');
const hasAllHeaders = (r, u) => { for (const [k, v] of Object.entries(SH.HEADERS)) assert.equal(r.headers.get(k), v, `${u} ${k}`); };

test('SCAN-01 (ZAP 10055): unknown paths get our own 404 with the full CSP, and nothing that names the framework', async () => {
  const probes = [['GET', '/sitemap.xml'], ['GET', '/.env'], ['GET', '/server.js'], ['GET', '/package.json'], ['GET', '/node_modules/express/package.json'],
    ['GET', '/lib/auth.js'], ['GET', '/.git/config'], ['GET', '/%E0%A4%A'], ['GET', '/no/such/page'], ['POST', '/no-such-form'], ['DELETE', '/index.html']];
  for (const [method, u] of probes) {
    const r = await fetch(base + u, { method }), body = await r.text();
    assert.equal(r.status, 404, `${method} ${u}`);
    hasAllHeaders(r, `${method} ${u}`);
    assert.match(r.headers.get('content-type'), /^text\/plain/, `${method} ${u}`);
    assert.equal(body, 'Not found', `${method} ${u}: generic body`);
    assert.doesNotMatch(body, /Cannot|express|stack|<pre>/i);
    assert.equal(r.headers.get('x-powered-by'), null);
  }
  const h = await fetch(base + '/.env', { method: 'HEAD' }); assert.equal(h.status, 404); hasAllHeaders(h, 'HEAD /.env');
});

test('SCAN-01: robots.txt exists, is plain text with all headers, and keeps crawlers off the API', async () => {
  const r = await fetch(base + '/robots.txt'), body = await r.text();
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /^text\/plain/); hasAllHeaders(r, '/robots.txt');
  assert.match(body, /^User-agent: \*$/m); assert.match(body, /^Disallow: \/api\/$/m);
});

test('SCAN-04 (ZAP 10015): the app page is revalidated on every visit; other static files keep their short cache', async () => {
  for (const u of ['/', '/index.html']) assert.equal((await fetch(base + u)).headers.get('cache-control'), 'no-cache', u);
  for (const u of ['/core.js', '/style.css', '/robots.txt']) assert.equal((await fetch(base + u)).headers.get('cache-control'), 'public, max-age=300', u);
});

test('SCAN-05 (ZAP 10050): every API answer is no-store, including errors raised before any route runs', async () => {
  const j = { 'content-type': 'application/json' };
  const cases = [
    ['GET /api/health', fetch(base + '/api/health'), 200],
    ['GET unknown API path', fetch(base + '/api/nope', { headers: { 'x-requested-with': 'eagle' } }), null],
    ['CSRF block (no custom header)', fetch(base + '/api/auth/login', { method: 'POST', headers: j, body: '{}' }), 403],
    ['CSRF block (foreign origin)', fetch(base + '/api/auth/login', { method: 'POST', headers: { ...j, 'x-requested-with': 'eagle', origin: 'https://evil.example' }, body: '{}' }), 403],
    ['malformed JSON', fetch(base + '/api/auth/login', { method: 'POST', headers: { ...j, 'x-requested-with': 'eagle' }, body: '{"a":' }), 400],
    ['oversized body', fetch(base + '/api/auth/login', { method: 'POST', headers: { ...j, 'x-requested-with': 'eagle' }, body: JSON.stringify({ a: 'x'.repeat(1100000) }) }), 413]
  ];
  for (const [name, p, status] of cases) {
    const r = await p; await r.arrayBuffer();
    if (status) assert.equal(r.status, status, name);
    assert.equal(r.headers.get('cache-control'), 'no-store', name); hasAllHeaders(r, name);
  }
});

test('SCAN-02 (ZAP 10098): the server never grants cross-origin reads, and vercel.json replaces the CDN default "*" with our own origin', async () => {
  for (const [u, method] of [['/', 'GET'], ['/style.css', 'GET'], ['/api/health', 'GET'], ['/api/auth/login', 'OPTIONS'], ['/nope', 'GET']]) {
    const r = await fetch(base + u, { method, headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } }); await r.arrayBuffer();
    assert.equal(r.headers.get('access-control-allow-origin'), null, `${method} ${u}`);
    assert.equal(r.headers.get('access-control-allow-credentials'), null, `${method} ${u}`);
  }
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const acao = v.headers.flatMap(b => b.headers.filter(h => h.key.toLowerCase() === 'access-control-allow-origin').map(h => [b.source, h.value]));
  assert.deepEqual(acao, [['/((?!api/).*)', 'https://exam-portal.buildwitheagle.com.et']], 'one override, on every static path, never "*"');
});

test('SCAN-06 (OpenVAS header log): the two recommended extra headers are sent', async () => {
  assert.equal(SH.HEADERS['X-Permitted-Cross-Domain-Policies'], 'none');
  assert.equal(SH.HEADERS['X-XSS-Protection'], '0');
  const r = await fetch(base + '/'); assert.equal(r.headers.get('x-permitted-cross-domain-policies'), 'none'); assert.equal(r.headers.get('x-xss-protection'), '0');
});
