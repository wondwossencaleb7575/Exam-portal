// Real-browser tests of the v4 interface: app shell (sidebar, breadcrumbs, command palette, notification center, profile menu, theme),
// the blueprint editor, the access-code start, the CSV column-mapping step and administrator exam cancellation.
// Run with: npm run test:e2e   (needs Playwright, a developer tool that is not a product dependency; see exam-player.e2e.js)
const test = require('node:test'), assert = require('node:assert/strict');
Object.assign(process.env, { ADMIN_EMAIL: 'admin@t.local', ADMIN_PASSWORD: 'Admin-Pass-12345', OTP_LOGIN_MODE: 'off' });
const { chromium } = require('playwright');
const { start } = require('../../server');
const { db } = require('../../lib/db');
const srv = start(0), base = `http://localhost:${srv.address().port}`;
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] }); });
test.after(async () => { await browser?.close(); srv.closeAllConnections(); srv.close(); await require('../../lib/db').close(); });

function api() {
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('sid=')) cookie = sc.split(';')[0];
    const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text();
    assert.ok(r.status < 300, `${method} ${url} -> ${r.status} ${JSON.stringify(data).slice(0, 300)}`); return data;
  };
  return { get: u => call('GET', u), post: (u, b) => call('POST', u, b || {}), put: (u, b) => call('PUT', u, b) };
}
const W = {};
async function world() {
  if (W.t) return W;
  for (let i = 0; i < 100 && !await db.prepare("SELECT 1 FROM users WHERE email='admin@t.local'").get(); i++) await new Promise(r => setTimeout(r, 50));
  const a = api(); await a.post('/api/auth/login', { email: 'admin@t.local', password: 'Admin-Pass-12345' }); W.a = a;
  const tt = await a.post('/api/admin/users', { email: 'teach@t.local', name: 'Teacher Tigist', role: 'teacher' }), t = api();
  await t.post('/api/auth/login', { email: 'teach@t.local', password: tt.temp_password }); await t.post('/api/auth/change-password', { current: tt.temp_password, next: 'Teacher-Pass-1234' }); W.t = t;
  W.cid = (await t.post('/api/classes', { name: 'Class A', grade: '10' })).id;
  const imp = await t.post(`/api/classes/${W.cid}/import-csv/commit`, { csv: 'student_number,full_name,email\nV1,Selamawit Bekele,stu@t.local' }), c = imp.credentials[0], s = api();
  await s.post('/api/auth/login', { email: c.email, password: c.temp_password }); await s.post('/api/auth/change-password', { current: c.temp_password, next: 'Student-Pass-123' });
  return W;
}
async function exam(title, extra = {}) {
  const { id } = await W.t.post('/api/exams', { title });
  await W.t.put(`/api/exams/${id}`, { title, minutes: 20, max_attempts: 1, release_mode: 'manual', subject_id: 1, class_ids: [W.cid], questions: [{ type: 'tf', stem: 'Zero is even.', key: { correct: 'true' }, marks: 1, topic: 'Numbers' }, { type: 'tf', stem: 'One is prime.', key: { correct: 'false' }, marks: 1, topic: 'Primes' }], ...extra });
  await W.t.post(`/api/exams/${id}/publish`); return id;
}
async function page(email, password, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, ...opts }), p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(base + '/#/login'); await p.fill('#em', email); await p.fill('#pw', password); await p.click('#f button[type=submit]'); await p.waitForSelector('#app');
  return { ctx, p, errors };
}

test('shell: sidebar, breadcrumbs, command palette (Ctrl+K) and theme switching work and persist', async () => {
  await world(); const { ctx, p, errors } = await page('admin@t.local', 'Admin-Pass-12345');
  await p.waitForSelector('text=Overview'); assert.equal(await p.locator('.sb-nav a[aria-current=page]').innerText(), 'Overview');
  await p.click('.sb-nav a[href="#/a/users"]'); await p.waitForSelector('.crumbs [aria-current]:has-text("Users")'); assert.equal(await p.locator('.sb-nav a[aria-current=page]').innerText(), 'Users');
  await p.keyboard.press('Control+k'); await p.waitForSelector('dialog.palette'); await p.fill('#pq', 'Selamawit');
  await p.waitForSelector('.palette .pi:has-text("Selamawit Bekele")'); await p.keyboard.press('ArrowDown'); await p.click('.palette .pi:has-text("Selamawit Bekele")');
  await p.waitForSelector('h1:has-text("Selamawit Bekele")'); assert.match(p.url(), /#\/a\/users\/\d+$/);
  await p.click('#prof'); await p.click('[data-th=dark]'); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await p.reload(); await p.waitForSelector('#app'); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'dark', 'the choice is remembered on this device');
  await p.click('#collapse'); assert.ok(await p.locator('#app.collapsed').count()); await p.reload(); await p.waitForSelector('#app.collapsed');
  assert.deepEqual(errors, []); await ctx.close();
});

test('notification center: a published exam reaches the student, opens the exam, and can be marked read', async () => {
  await world(); const id = await exam('Notified quiz');
  const { ctx, p, errors } = await page('stu@t.local', 'Student-Pass-123');
  await p.waitForSelector('#bell-dot:not([hidden])'); await p.click('#bell'); await p.waitForSelector('.pop .notif:has-text("New exam: Notified quiz")');
  await p.click('.pop .notif:has-text("New exam: Notified quiz")'); await p.waitForSelector('h1:has-text("Notified quiz")'); assert.match(p.url(), new RegExp(`#/s/exam/${id}$`));
  await p.click('#bell'); await p.click('#nra'); await p.waitForFunction(() => document.querySelector('#bell-dot').hidden);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.email=? AND read_at IS NULL').get('stu@t.local')).n, 0);
  assert.deepEqual(errors, []); await ctx.close();
});

test('access code: the student must type it to start; a wrong code is explained', async () => {
  await world(); const id = await exam('Coded quiz', { access_code: 'HALL7' });
  const { ctx, p, errors } = await page('stu@t.local', 'Student-Pass-123');
  await p.evaluate(x => location.hash = x, `#/s/exam/${id}`); await p.waitForSelector('#acode');
  await p.click('#go'); assert.match(await p.locator('#er').innerText(), /access code/i);
  await p.fill('#acode', 'WRONG'); await p.click('#go'); await p.waitForSelector('#er:has-text("not correct")');
  await p.fill('#acode', 'hall7'); await p.click('#go'); await p.waitForSelector('.xwrap'); await p.waitForSelector('#sv');
  assert.deepEqual(errors, []); await ctx.close();
});

test('blueprint editor: rows are added in the builder and the saved paper is compared with the plan', async () => {
  await world(); const { id } = await W.t.post('/api/exams', { title: 'Blueprint draft' });
  await W.t.put(`/api/exams/${id}`, { title: 'Blueprint draft', minutes: 20, max_attempts: 1, release_mode: 'manual', subject_id: 1, class_ids: [W.cid], questions: [{ type: 'tf', stem: 'A', key: { correct: 'true' }, marks: 3, topic: 'Algebra' }, { type: 'tf', stem: 'B', key: { correct: 'true' }, marks: 1, topic: 'Geometry' }] });
  const { ctx, p, errors } = await page('teach@t.local', 'Teacher-Pass-1234');
  await p.evaluate(x => location.hash = x, `#/t/exam/${id}/edit`); await p.waitForSelector('#bpadd');
  await p.click('#bpadd'); await p.fill('[data-bp="0"][data-bk="key"]', 'Algebra'); await p.fill('[data-bp="0"][data-bk="percent"]', '75');
  await p.click('#bpadd'); await p.fill('[data-bp="1"][data-bk="key"]', 'Geometry'); await p.fill('[data-bp="1"][data-bk="percent"]', '25');
  await p.click('#sv'); await p.waitForSelector('#bpr :text("On plan")');
  assert.deepEqual(JSON.parse((await db.prepare('SELECT blueprint FROM exams WHERE id=?').get(id)).blueprint).map(b => [b.key, b.percent]), [['Algebra', 75], ['Geometry', 25]]);
  assert.deepEqual(errors, []); await ctx.close();
});

test('CSV import: the teacher maps their own column names, then previews and imports', async () => {
  await world(); const { ctx, p, errors } = await page('teach@t.local', 'Teacher-Pass-1234');
  await p.evaluate(() => location.hash = '#/t/bank'); await p.click('[data-qimp]');
  const csv = 'Kind,Question Text,A,B,Right answer,Points,Unit Name\nmcq,Which is even?,3,4,B,2,Unit 1\ntf,Ten is even.,,,true,1,Unit 1\n';
  await p.setInputFiles('#qif', { name: 'mine.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await p.waitForSelector('#qimgo');
  // "Question Text", "A", "B" and "Points" are recognised automatically; "Kind", "Right answer" and "Unit Name" are mapped by hand
  assert.equal(await p.locator('[data-map="1"]').inputValue(), 'question'); assert.equal(await p.locator('[data-map="5"]').inputValue(), 'marks');
  await p.click('#qimgo'); await p.waitForSelector('#qimerr:has-text("type")');
  await p.selectOption('[data-map="0"]', 'type'); await p.selectOption('[data-map="4"]', 'correct_answer'); await p.selectOption('[data-map="6"]', 'category');
  await p.click('#qimgo'); await p.waitForSelector('#qigo:has-text("Import 2 questions")');
  await p.click('#qigo'); await p.click('dialog:last-of-type #y'); await p.waitForSelector('text=Import finished');
  const rows = await db.prepare("SELECT type,category,marks FROM questions WHERE stem IN ('Which is even?','Ten is even.') ORDER BY type").all();
  assert.deepEqual(rows.map(r => [r.type, r.category, r.marks]), [['mcq', 'Unit 1', 2], ['tf', 'Unit 1', 1]]);
  assert.deepEqual(errors, []); await ctx.close();
});

test('administrator cancels an exam from the oversight page; the student sees it cancelled', async () => {
  await world(); const id = await exam('Cancelled quiz');
  const { ctx, p, errors } = await page('admin@t.local', 'Admin-Pass-12345');
  await p.evaluate(x => location.hash = x, `#/a/exams/${id}`); await p.click('#x-cancel'); await p.fill('#cr', 'Exam hall unavailable');
  await p.click('dialog button[type=submit]'); await p.waitForSelector('text=Cancelled');
  const s = await page('stu@t.local', 'Student-Pass-123'); await s.p.waitForSelector('.card:has-text("Cancelled quiz") >> text=Exam hall unavailable');
  assert.deepEqual([...errors, ...s.errors], []); await ctx.close(); await s.ctx.close();
});

test('phone width: the app shell has no sideways scrolling and the menu opens as a drawer', async () => {
  await world(); const { ctx, p, errors } = await page('teach@t.local', 'Teacher-Pass-1234', { viewport: { width: 375, height: 760 }, isMobile: true, hasTouch: true });
  for (const h of ['#/t', '#/t/bank', '#/t/exams', '#/t/insights', '#/t/grading']) { await p.evaluate(x => location.hash = x, h); await p.waitForTimeout(500); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, h + ' scrolls sideways'); }
  await p.click('#menubtn'); await p.waitForSelector('#app.open'); await p.click('.sb-nav a[href="#/t/classes"]'); await p.waitForSelector('#app:not(.open)');
  assert.deepEqual(errors, []); await ctx.close();
});
