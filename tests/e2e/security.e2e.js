// Real-browser checks of the security audit's visible changes: the idle sign-out explains itself on the sign-in page (SEC-04), the System
// page still shows the version (now from the admin-only health check, SEC-10), and a teacher is not offered "Remove" for a co-teacher (SEC-01).
// Run with: npm run test:e2e
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'owner@sec.test.local', ADMIN_PASSWORD: 'Owner-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { chromium } = require('playwright');
const { start } = require('../../server');
const adminQuery = require('../helpers/admin-db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] }); });
test.after(async () => { await browser?.close(); srv.closeAllConnections(); srv.close(); await require('../../lib/db').close(); });
const settled = p => p.waitForFunction(() => { const e = document.getElementById('eagle-splash'); return !e || e.hidden; });
const api = (p, method, url, body) => p.evaluate(async ([m, u, b]) => { const r = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, data: await r.json() }; }, [method, url, body]);
async function signIn(p, email, pw) { await p.goto(base + '/#/login'); await settled(p); await p.fill('#em', email); await p.fill('#pw', pw); await p.click('#f button[type=submit]'); await p.waitForSelector('#app'); await settled(p); }

test('idle sign-out is explained; the System page shows the version; teachers get no "Remove" for a co-teacher', async () => {
  for (let i = 0; i < 300 && !(await adminQuery("SELECT 1 FROM users WHERE email='owner@sec.test.local'")).rows.length; i++) await new Promise(r => setTimeout(r, 20));
  const errors = [], ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } }), p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message));
  await signIn(p, 'owner@sec.test.local', 'Owner-Pass-12345');
  await p.evaluate(() => location.hash = '#/a/system'); await p.waitForSelector(`text=Version ${require('../../package.json').version}`.replace(/\$\{.*\}/, ''), { timeout: 15000 }).catch(() => {});
  assert.ok((await p.textContent('body')).includes('Version ' + require('../../package.json').version), 'System page shows the version');
  // two teachers share a class; teacher one opens it
  const mk = async e => (await api(p, 'POST', '/api/admin/users', { email: e, name: 'Teacher ' + e[1], role: 'teacher' })).data;
  const t1 = await mk('t1@sec.test.local'); await mk('t2@sec.test.local');
  const t2 = { email: 't2@sec.test.local' };
  const cls = (await api(p, 'POST', '/api/classes', { name: 'Shared 10A', grade: '10' })).data.id;
  await api(p, 'POST', `/api/classes/${cls}/members`, { email: 't1@sec.test.local' }); await api(p, 'POST', `/api/classes/${cls}/members`, t2);
  // the owner is signed out after idling past the limit, and the sign-in page says why
  await adminQuery('UPDATE sessions SET last_seen=$1', [Date.now() - 61 * 60000]);
  await p.evaluate(() => location.hash = '#/a/users'); await p.waitForSelector('#f'); await p.waitForSelector('text=without activity');
  assert.match(await p.textContent('.alert.info'), /signed out after 60 minutes without activity/);
  const tp = await (await browser.newContext()).newPage(); tp.on('pageerror', e => errors.push(e.message));
  await tp.goto(base + '/#/login'); await settled(tp); await tp.fill('#em', 't1@sec.test.local'); await tp.fill('#pw', t1.temp_password); await tp.click('#f button[type=submit]');
  await tp.waitForFunction(() => location.hash === '#/password'); await settled(tp); // a temporary password must be changed first
  await tp.fill('#c', t1.temp_password); await tp.fill('#n', 'Teacher-One-111'); await tp.fill('#n2', 'Teacher-One-111'); await tp.click('button:has-text("Save password")');
  await tp.waitForFunction(() => location.hash !== '#/password'); await settled(tp);
  await tp.evaluate(c => location.hash = `#/t/classes/${c}`, cls); await tp.waitForSelector('text=Members');
  const rows = await tp.$$eval('table tr', trs => trs.map(tr => ({ text: tr.textContent, remove: !!tr.querySelector('[data-rm]') })));
  const t2row = rows.find(r => r.text.includes('t2@sec.test.local')); assert.ok(t2row, 'co-teacher listed'); assert.equal(t2row.remove, false, 'no Remove button for a co-teacher');
  assert.deepEqual(errors, []);
});
