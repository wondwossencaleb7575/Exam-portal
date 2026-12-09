'use strict';
// Security suite 4: input handling. SQL injection (dynamic probes plus a static guard on every SQL template), stored XSS (data is returned
// as inert JSON, the front end escapes it, and a static guard flags new unescaped interpolations), CSV formula injection, image uploads.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { start } = require('../server');
const { db } = require('../lib/db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
test.after(async () => { srv.closeAllConnections(); srv.close(); await require('../lib/db').close(); });
const H = require('./helpers/client')(base), { ok } = H;
const ROOT = path.join(__dirname, '..');
let W;

test('setup', async () => { W = await require('./helpers/world')(H, { ownerEmail: 'owner@sec.test.local', ownerPw: 'Owner-Pass-12345' }); });

const PAYLOADS = ["' OR '1'='1", "'; DROP TABLE users;--", '1; DELETE FROM sessions', "\\' UNION SELECT pw_hash FROM users--", '%_%', '\u0000', "') OR 1=1 --", 'name DESC; DROP TABLE exams'];
test('SQL injection: hostile search, filter and sort values are treated as data everywhere (no 500, no change, no extra rows)', async () => {
  const counts = async () => [(await db.prepare('SELECT COUNT(*) n FROM users').get()).n, (await db.prepare('SELECT COUNT(*) n FROM exams').get()).n, (await db.prepare('SELECT COUNT(*) n FROM sessions').get()).n];
  const before = await counts(), e = encodeURIComponent;
  for (const p of PAYLOADS) {
    const probes = [[W.owner, `/api/admin/users?q=${e(p)}&role=${e(p)}&status=${e(p)}&sort=${e(p)}`], [W.owner, `/api/admin/audit?action=${e(p)}&actor=${e(p)}&from=${e(p)}`], [W.owner, `/api/search?q=${e(p)}`],
      [W.owner, `/api/students?q=${e(p)}&sort=${e(p)}&dir=${e(p)}&status=${e(p)}&class_id=${e(p)}`], [W.t1, `/api/questions?q=${e(p)}&topic=${e(p)}&type=${e(p)}`], [W.t1, `/api/exams?q=${e(p)}&status=${e(p)}&sort=${e(p)}`],
      [W.t1, `/api/students?q=${e(p)}`], [W.t1, `/api/search?q=${e(p)}`], [W.t1, `/api/insights?exam_id=${e(p)}&class_id=${e(p)}`], [W.stu['s1@sec.test.local'], `/api/search?q=${e(p)}`]];
    for (const [c, u] of probes) { const r = await c.get(u); assert.ok(r.status < 500, `${u} → ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`); assert.equal(/syntax error|relation "|column "|ERROR:/i.test(JSON.stringify(r.data)), false, u); }
    const found = await W.t1.get(`/api/students?q=${e(p)}`); assert.ok(found.status === 400 || found.data.items.length === 0, 'an injection never widens a search: ' + p);
    assert.ok([400, 404, 409].includes((await W.owner.post('/api/admin/users', { email: p, name: p, role: 'teacher' })).status), 'hostile values in a body are validated: ' + p);
  }
  assert.deepEqual(await counts(), before, 'no rows added or removed by any probe');
});

test('SQL injection (static guard): no SQL template in lib/ or routes/ interpolates request data', () => {
  const offenders = [];
  for (const dir of ['lib', 'routes']) for (const f of fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(ROOT, dir, f), 'utf8'), re = /(?:prepare|query|exec)\(\s*`([\s\S]*?)`/g; let m;
    // Allowed: a lookup in an UPPER_CASE allowlist map (SORTS[req.query.sort]) and the signed-in user's own server-side record (req.user).
    while ((m = re.exec(src))) for (const x of m[1].matchAll(/\$\{([^}]*)\}/g)) {
      const e = x[1].replace(/\b[A-Z][A-Z0-9_]*\[[^\]]*\]/g, 'ALLOWLISTED').replace(/\breq\.user\.\w+/g, 'USER');
      if (/\breq\b|\.body\b|\.query\b|\.params\b|\bheaders\b|\bcookies?\b/.test(e)) offenders.push(`${dir}/${f}: \${${x[1]}}`);
    }
  }
  assert.deepEqual(offenders, [], 'request data must be passed as a parameter (?), never written into SQL text');
});

const XSS = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
test('stored XSS: hostile text is stored and returned as inert JSON data (never as HTML), and the front end\'s esc() neutralises it', async () => {
  const id = ok(await W.t1.post('/api/questions', { type: 'tf', stem: XSS, key: { correct: 'true' }, marks: 1, topic: 'T' + XSS.slice(0, 20) })).id;
  const r = await W.t1.get(`/api/questions/${id}`); assert.match(r.headers.get('content-type'), /^application\/json/); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.data.stem, XSS, 'stored exactly as typed (escaping is the renderer\'s job, so maths and code are not mangled)');
  ok(await W.owner.post('/api/notifications/announcements', { title: XSS, body: XSS, audience: 'all' }));
  const n = ok(await W.stu['s1@sec.test.local'].get('/api/notifications/announcements')); assert.ok(JSON.stringify(n).includes('onerror'));
  // the front end's escaping helper, loaded from public/core.js itself
  const line = fs.readFileSync(path.join(ROOT, 'public/core.js'), 'utf8').split('\n').find(l => l.startsWith('const esc ='));
  const esc = vm.runInNewContext(line.replace('const esc =', '(').replace(/;\s*$/, '') + ')');
  const out = esc(XSS + `'"&`); assert.equal(/[<>"']/.test(out), false); assert.equal(out.includes('&lt;script&gt;'), true);
  assert.equal(esc(null), ''); assert.equal(esc(undefined), '');
});

// Every ${...} in the front end that inserts a bare text field must go through esc() (or be one of the reviewed, non-HTML uses below).
// A new unescaped interpolation of a name/title/email/stem/... fails this test until it is escaped or reviewed and added here.
const REVIEWED = {
  'admin.js': ['C.title', 'C.body'],                     // static dialog text defined in the same function
  'students.js': ['c.name', 's.name', 'b.dataset.name'], // plain-text dialog messages (confirmDlg escapes them) and classLabel (escaped where used)
  'teacher.js': ['c.name'], 'platform.js': ['u.name']    // plain-text titles/messages that the dialog helpers escape
};
test('XSS (static guard): text fields are never interpolated into front-end HTML without esc()', () => {
  const TEXT = /^[\w$.?]+\.(name|title|email|stem|text|body|message|instructions|topic|reason|feedback|explanation|subject|label|school_name|student_number|section|note|notes|description|footer_note|address|filename)$/;
  const bad = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.js'))) {
    const s = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8'); let i = 0;
    while ((i = s.indexOf('${', i)) !== -1) {
      let d = 1, j = i + 2; while (j < s.length && d) { if (s[j] === '{') d++; else if (s[j] === '}') d--; j++; }
      const e = s.slice(i + 2, j - 1).trim(); i = j;
      if (TEXT.test(e) && !(REVIEWED[f] || []).includes(e)) bad.push(`${f}: \${${e}}`);
    }
  }
  assert.deepEqual(bad, []);
  // and the policy that makes a missed escape far less dangerous: no inline script can run
  const csp = require('../lib/securityHeaders').CSP; // the one definition server.js and vercel.json send (parity: security-headers.test.js)
  assert.match(csp, /script-src 'self'(;|$)/); assert.equal(/script-src[^;]*(unsafe|data:|\*)/.test(csp), false);
  assert.match(csp, /style-src 'self'(;|$)/, 'and no inline style can be injected either');
  assert.match(fs.readFileSync(path.join(ROOT, 'public/core.js'), 'utf8'), /trust: false/, 'KaTeX never trusts \\href, \\url or HTML commands');
});

test('CSV formula injection: exported cells that a spreadsheet would evaluate are written as text', async () => {
  const CSV = require('../lib/csv');
  for (const v of ['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1']) assert.ok(CSV.safe(v).startsWith("'"), JSON.stringify(v));
  assert.equal(CSV.safe(-5), '-5', 'real numbers are untouched');
  ok(await W.t1.post(`/api/classes/${W.c1}/import-csv/commit`, { csv: 'student_number,full_name,email\nF1,=1+1 Formula,f1@sec.test.local' }));
  const out = (await W.t1.get(`/api/classes/${W.c1}/members.csv`)).data; assert.ok(typeof out === 'string' && out.includes(`'=1+1 Formula`), 'the exported roster neutralises it');
});

test('image uploads: only real JPEG/PNG/GIF/WebP bytes are accepted; SVG and disguised files are refused; images are served as images, privately', async () => {
  const png = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C6300010000050001', 'hex');
  const up = d => W.t1.post('/api/images', { data: d });
  assert.equal((await up('data:image/svg+xml;base64,' + Buffer.from('<svg onload="alert(1)"/>').toString('base64'))).status, 400, 'SVG');
  assert.equal((await up('data:image/png;base64,' + Buffer.from('<html><script>alert(1)</script></html>').toString('base64'))).status, 400, 'HTML labelled as PNG');
  assert.equal((await up('data:text/html;base64,PGh0bWw+')).status, 400);
  const id = ok(await up('data:image/png;base64,' + png.toString('base64'))).id;
  const r = await W.t1.get(`/api/images/${id}`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await W.t2.get(`/api/images/${id}`)).status, 404, 'another teacher'); assert.equal((await W.stu['s1@sec.test.local'].get(`/api/images/${id}`)).status, 404, 'a student with no exam using it');
  assert.equal((await W.stu['s1@sec.test.local'].post('/api/images', { data: 'data:image/png;base64,' + png.toString('base64') })).status, 403, 'students cannot upload');
});
