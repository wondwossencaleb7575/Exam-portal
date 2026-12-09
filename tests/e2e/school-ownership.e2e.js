// Real-browser test of school ownership: one-time setup creates the owner, the owner grants read-only support access, the support person
// sees only the support workspace (banner with end time, technical menu, refused pages), the owner reviews the activity and revokes it.
// Run with: npm run test:e2e
const test = require('node:test'), assert = require('node:assert/strict');
const TOKEN = 'school-only-setup-token-e2e-0123456789';
for (const k of ['ADMIN_EMAIL', 'ADMIN_PASSWORD']) delete process.env[k];
Object.assign(process.env, { SETUP_TOKEN: TOKEN, OTP_LOGIN_MODE: 'off' });
const { chromium } = require('playwright');
const { start } = require('../../server');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] }); });
test.after(async () => { await browser?.close(); srv.closeAllConnections(); srv.close(); await require('../../lib/db').close(); });
// The eagle loading screen covers (and deliberately disables) the page for a moment after signing in: act only once it is gone, as a person would.
const settled = p => p.waitForFunction(() => { const e = document.getElementById('eagle-splash'); return !e || e.hidden; });

test('setup → owner → grant support → read-only support workspace → activity → revoke', async () => {
  const errors = [], ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } }), p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message));
  await p.goto(base + '/#/login'); await p.click('a[href="#/setup"]'); await p.waitForSelector('#sf'); await settled(p);
  await p.fill('#tk', 'wrong-token-wrong-token-wrong'); await p.fill('#nm', 'Selam Admassu'); await p.fill('#em2', 'owner@school.example'); await p.fill('#p1', 'Owner-Pass-2026'); await p.fill('#p2', 'Owner-Pass-2026');
  await p.click('#sf button'); await p.waitForSelector('#er:has-text("not correct")');
  await p.fill('#tk', TOKEN); await p.click('#sf button'); await p.waitForSelector('text=Your portal is ready');
  await p.click('a[href="#/login"]'); await p.fill('#em', 'owner@school.example'); await p.fill('#pw', 'Owner-Pass-2026'); await p.click('#f button[type=submit]'); await p.waitForSelector('#app'); await settled(p);
  await p.evaluate(() => location.hash = '#/setup'); await p.waitForSelector('text=Setup is complete');
  await p.evaluate(() => location.hash = '#/a/support'); await p.waitForSelector('#gs'); await p.click('#gs');
  await p.fill('#sn', 'Dev Helper'); await p.fill('#se', 'dev@helper.example'); await p.fill('#sr', 'Help with the sign-in problem'); await p.click('dialog button[type=submit]');
  await p.waitForSelector('text=Support access granted'); const temp = (await p.textContent('dialog .pw')).trim(); await p.click('dialog button:has-text("Done")');

  const c2 = await browser.newContext({ viewport: { width: 1280, height: 820 } }), s = await c2.newPage(); s.on('pageerror', e => errors.push(e.message));
  await s.goto(base + '/#/login'); await s.fill('#em', 'dev@helper.example'); await s.fill('#pw', temp); await s.click('#f button[type=submit]');
  await s.waitForSelector('#n'); await settled(s); await s.fill('#c', temp); await s.fill('#n', 'Dev-Helper-Pass-9'); await s.fill('#n2', 'Dev-Helper-Pass-9'); await s.click('#f button');
  await s.waitForSelector('#main h1:has-text("System health")'); await settled(s);
  assert.match(await s.textContent('#main .alert.warn'), /Support access, read-only\.[\s\S]*Ends \w{3} \d/);
  assert.deepEqual(await s.$$eval('.sb-nav a span', a => a.map(x => x.textContent)), ['System health', 'Exams', 'Years & subjects', 'Settings']);
  await s.evaluate(() => location.hash = '#/a/users'); await s.waitForFunction(() => location.hash === '#/a/system');

  await p.evaluate(() => location.hash = '#/a/support'); await p.waitForSelector('[data-act]'); await p.click('[data-act]'); await p.waitForSelector('dialog td:has-text("request")');
  await p.click('dialog button:has-text("Close")'); await p.click('[data-rv]'); await p.click('dialog #y'); await p.waitForSelector('text=Revoked');
  await s.evaluate(() => location.hash = '#/a/exams'); await s.waitForFunction(() => location.hash === '#/login');
  assert.deepEqual(errors, []); await ctx.close(); await c2.close();
});
