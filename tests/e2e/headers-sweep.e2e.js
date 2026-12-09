// Real-browser sweep of the security headers (CSP, COEP): signs in as owner, teacher and student, visits every page of each area on a
// desktop and a phone viewport, with maths (KaTeX), charts, meters and dialogs on screen, and records every CSP violation, blocked
// request, failed static file and console error. The policy under test is the one the server really sends (lib/securityHeaders.js).
// SWEEP_FORCE_POLICY=1 instead forces that policy onto whatever the server sends (used to measure the code BEFORE it was made compliant).
// Run with: npm run test:e2e
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { chromium, devices } = require('playwright');
const { start } = require('../../server');
const SH = require('../../lib/securityHeaders');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
const H = require('../helpers/client')(base), { ok } = H;
let browser, W;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] }); });
test.after(async () => { await browser?.close(); srv.closeAllConnections(); srv.close(); await require('../../lib/db').close(); });
const settled = p => p.waitForFunction(() => { const e = document.getElementById('eagle-splash'); const l = document.getElementById('eagle-loader'); return (!e || e.hidden) && (!l || l.hidden || getComputedStyle(l).display === 'none'); }, null, { timeout: 20000 });

const FORCE = process.env.SWEEP_FORCE_POLICY === '1';
const problems = [];
async function newPage(label, opts = { viewport: { width: 1280, height: 860 } }) {
  const ctx = await browser.newContext(opts), p = await ctx.newPage();
  await p.addInitScript(() => { window.__v = []; document.addEventListener('securitypolicyviolation', e => window.__v.push({ d: e.effectiveDirective, b: e.blockedURI, s: (e.sample || '').slice(0, 80), src: (e.sourceFile || '').split('/').pop() + ':' + e.lineNumber })); });
  if (FORCE) await p.route('**/*', async route => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const r = await route.fetch(), h = { ...r.headers(), 'content-security-policy': SH.CSP, 'cross-origin-embedder-policy': SH.HEADERS['Cross-Origin-Embedder-Policy'] };
    await route.fulfill({ response: r, headers: h });
  });
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource: the server responded with a status of (401|403|404|409)/.test(m.text())) problems.push(`${label} console: ${m.text().slice(0, 200)}`); });
  p.on('pageerror', e => problems.push(`${label} pageerror: ${e.message.slice(0, 200)}`));
  p.on('requestfailed', r => problems.push(`${label} requestfailed: ${r.url().replace(base, '')} ${r.failure()?.errorText}`));
  p.on('response', r => { if (r.status() >= 400 && !r.url().includes('/api/')) problems.push(`${label} static ${r.status()}: ${r.url().replace(base, '')}`); });
  return p;
}
const violations = [], SHOTS = process.env.SWEEP_SHOTS; let shotN = 0; // SWEEP_SHOTS=<dir>: full-page screenshot after every visit (before/after visual diff)
async function visit(p, label, hash, extra) {
  await p.evaluate(h => { location.hash = h; }, hash); await settled(p);
  await p.waitForLoadState('networkidle').catch(() => {}); await p.waitForTimeout(250);
  if (extra) { await extra(p); await p.waitForTimeout(250); }
  const v = await p.evaluate(() => window.__v.splice(0)); for (const x of v) violations.push({ page: `${label} ${hash}`, ...x });
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${String(++shotN).padStart(3, '0')}-${label}-${hash.replace(/[^a-z]+/gi, '_')}.png`, fullPage: true, animations: 'disabled', caret: 'hide' });
}
async function signIn(p, email, pw) { await p.goto(base + '/#/login'); await settled(p); await p.fill('#em', email); await p.fill('#pw', pw); await p.click('#f button[type=submit]'); await p.waitForSelector('#app'); await settled(p); }
const closeDialogs = p => p.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));

test('setup: a fake school with released results, maths and charts', async () => {
  W = await require('../helpers/world')(H, { ownerEmail: 'owner@sec.test.local', ownerPw: 'Owner-Pass-12345' });
  const { id } = ok(await W.t1.post('/api/exams', { title: 'Maths with KaTeX' }));
  ok(await W.t1.put(`/api/exams/${id}`, { title: 'Maths with KaTeX', instructions: 'Use $\\pi \\approx 3.14$.', minutes: 30, max_attempts: 1, release_mode: 'manual', show_answers: 1, class_ids: [W.c1], questions: [
    { type: 'mcq', stem: 'Solve $x^2 - 5x + 6 = 0$. The roots are:', options: [{ id: 'a', text: '$2, 3$' }, { id: 'b', text: '$\\frac{1}{2}, 6$' }], key: { correct: ['a'] }, marks: 2, topic: 'Algebra', explanation: '$(x-2)(x-3)=0$' },
    { type: 'numeric', stem: 'Evaluate $$\\int_0^1 2x\\,dx$$', key: { value: 1, tol: 0 }, marks: 2, topic: 'Calculus' },
    { type: 'tf', stem: '$\\sqrt{16} = 4$ and $\\sum_{k=1}^{3} k = 6$', key: { correct: 'true' }, marks: 1, topic: 'Algebra' }] }));
  ok(await W.t1.post(`/api/exams/${id}/publish`)); W.ek = id;
  for (const [s, right] of [['s1', true], ['s2', false]]) {
    const c = W.stu[`${s}@sec.test.local`], a = ok(await c.post(`/api/student/exams/${id}/start`)), q = a.questions;
    const val = t => t.type === 'mcq' ? [right ? 'a' : 'b'] : t.type === 'numeric' ? (right ? '1' : '2') : (right ? 'true' : 'false');
    ok(await c.put(`/api/student/attempts/${a.attempt.id}/answers`, { items: q.map((t, i) => ({ eq_id: t.id, value: val(t), seq: i + 1 })) }));
    ok(await c.post(`/api/student/attempts/${a.attempt.id}/submit`, {})); W[s + 'att'] = a.attempt.id;
  }
  ok(await W.t1.post(`/api/exams/${id}/finalize`, {})); ok(await W.t1.post(`/api/exams/${id}/release`, {}));
  W.live = ok(await W.stu['s1@sec.test.local'].post(`/api/student/exams/${W.e1}/start`)).attempt.id; // an exam in progress, for the exam player
  ok(await W.owner.post('/api/notifications/announcements', { title: 'Welcome', body: 'Term starts Monday', audience: 'all' }));
});

test('every page, every role, desktop and phone: no CSP violations, no blocked or failed resources, no console errors', async () => {
  const owner = await newPage('owner'); await signIn(owner, 'owner@sec.test.local', 'Owner-Pass-12345');
  for (const h of ['#/a', '#/a/users', `#/a/users/${W.ids['t1@sec.test.local']}`, `#/a/users/${W.ids['s1@sec.test.local']}`, '#/a/students', '#/a/classes', `#/a/classes/${W.c1}`, '#/a/exams', `#/a/exams/${W.ek}`,
    '#/a/academics', '#/a/audit', '#/a/settings', '#/a/system', '#/a/support', '#/announcements', '#/notifications', '#/account', '#/setup'])
    await visit(owner, 'owner', h);
  await visit(owner, 'owner', '#/a/users', async p => { const b = await p.$('button:has-text("Add"), button:has-text("New")'); if (b) { await b.click(); await p.waitForSelector('dialog[open]').catch(() => {}); } });
  await closeDialogs(owner);
  await visit(owner, 'owner', '#/a/students', async p => { const b = await p.$('button:has-text("Import")'); if (b) { await b.click(); await p.waitForSelector('dialog[open]').catch(() => {}); } });
  await closeDialogs(owner);
  await owner.click('.bell, [aria-label*="otification"]').catch(() => {}); await owner.waitForTimeout(300);

  const t = await newPage('teacher'); await signIn(t, 't1@sec.test.local', 'Teacher-One-111');
  for (const h of ['#/t', '#/t/exams', `#/t/exam/${W.ek}`, `#/t/exam/${W.ek}/edit`, `#/t/exam/${W.ek}/preview`, `#/t/exam/${W.ek}/results`, `#/t/attempt/${W.s1att}`, '#/t/exams/new',
    '#/t/bank', '#/t/bank/new', '#/t/classes', `#/t/classes/${W.c1}`, '#/t/students', '#/t/grading', '#/t/analytics', '#/t/insights', `#/t/exam/${W.e1}/results`])
    await visit(t, 'teacher', h);
  await visit(t, 'teacher', `#/t/exam/${W.ek}/edit`, async p => { const b = await p.$('button:has-text("question bank")'); if (b) { await b.click(); await p.waitForSelector('dialog[open]').catch(() => {}); } });
  await closeDialogs(t);
  await visit(t, 'teacher', `#/t/classes/${W.c1}`, async p => { const b = await p.$('[data-rm]'); if (b) { await b.click(); await p.waitForSelector('dialog[open]').catch(() => {}); } });
  await closeDialogs(t);

  for (const [label, opts] of [['student', { viewport: { width: 1280, height: 860 } }], ['student-phone', { ...devices['iPhone 13'] }]]) {
    const s = await newPage(label, opts); await signIn(s, 's1@sec.test.local', 'Student-Pass-123');
    for (const h of ['#/s', '#/s/results', `#/s/result/${W.s1att}`, '#/s/performance', `#/s/exam/${W.ek}`, `#/s/exam/${W.e1}`, `#/s/attempt/${W.live}`, '#/notifications', '#/account'])
      await visit(s, label, h);
  }
  const tp = await newPage('teacher-phone', { ...devices['Pixel 7'] }); await signIn(tp, 't1@sec.test.local', 'Teacher-One-111');
  for (const h of ['#/t', `#/t/exam/${W.ek}/results`, '#/t/insights']) await visit(tp, 'teacher-phone', h);
  const lp = await newPage('signed-out'); await lp.goto(base + '/#/login'); await settled(lp); await visit(lp, 'signed-out', '#/'); await visit(lp, 'signed-out', '#/login');

  // headers really sent, and the page really is cross-origin isolated (COEP + COOP)
  const r = await (await newPage('headers')).goto(base + '/');
  if (!FORCE) { assert.equal(r.headers()['content-security-policy'], SH.CSP); assert.equal(r.headers()['cross-origin-embedder-policy'], 'require-corp'); assert.equal(await owner.evaluate(() => crossOriginIsolated), true, 'crossOriginIsolated'); }
  // KaTeX really rendered (not blocked) on the student's released result
  const sp = await newPage('katex'); await signIn(sp, 's1@sec.test.local', 'Student-Pass-123'); await visit(sp, 'katex', `#/s/result/${W.s1att}`);
  assert.ok(await sp.$$eval('.katex', n => n.length) >= 3, 'maths is rendered by KaTeX');

  // file downloads (blob: link) still work under the policy
  await owner.evaluate(() => { location.hash = '#/a/users'; }); await settled(owner); await owner.waitForSelector('[data-download]');
  const [dl] = await Promise.all([owner.waitForEvent('download', { timeout: 15000 }), owner.click('[data-download]')]);
  assert.match(dl.suggestedFilename(), /\.csv$/i, 'CSV export downloads');
  // JavaScript off: the <noscript> message is styled by /noscript.css (no inline <style>) and the splash is hidden
  const nctx = await browser.newContext({ javaScriptEnabled: false }), np = await nctx.newPage(), nerr = [];
  np.on('console', m => { if (m.type() === 'error') nerr.push(m.text()); }); np.on('response', r => { if (r.status() >= 400) nerr.push(`${r.status()} ${r.url()}`); });
  await np.goto(base + '/'); await np.waitForLoadState('networkidle');
  assert.equal(await np.locator('.noscript-msg').isVisible(), true, 'noscript message shown');
  assert.equal(await np.locator('#eagle-splash').isVisible(), false, 'splash hidden without JavaScript');
  assert.equal(await np.locator('.noscript-msg').evaluate(e => getComputedStyle(e).paddingTop), '24px', 'noscript.css applied');
  assert.deepEqual(nerr, [], 'no console errors / failed requests with JavaScript off');

  const by = {}; for (const v of violations) { const k = `${v.d} | ${v.s || v.b} | ${v.src}`; (by[k] ||= []).push(v.page); }
  if (process.env.SWEEP_REPORT) { console.log(`VIOLATIONS ${violations.length} (distinct ${Object.keys(by).length})`); for (const [k, pages] of Object.entries(by)) console.log(`  ${pages.length}x ${k}  e.g. ${pages[0]}`); console.log('PROBLEMS', problems.length); for (const x of [...new Set(problems)].filter(x => !x.includes('Applying inline style')).slice(0, 40)) console.log('  ' + x); }
  assert.deepEqual(Object.keys(by), [], 'CSP violations');
  assert.deepEqual([...new Set(problems)], [], 'blocked or failed resources / console errors');
});
