const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { db, tx, check: dbCheck, close: dbClose } = require('./lib/db');
const A = require('./lib/auth');
const { HttpError } = require('./lib/http');
const { sweepExpired } = require('./lib/grading');
const { audit } = require('./lib/audit');
const compression = require('compression');
const { log, requestLogger } = require('./lib/log');
const OTP = require('./lib/otp');
const mailer = require('./lib/mailer');
const VERSION = require('./package.json').version;

const PORT = process.env.PORT || 3000;
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);

// ---- request ids + structured access log, then gzip (JSON, CSV, HTML, JS and CSS shrink a lot; matters on slow school links) ----
app.use(requestLogger);
app.use(compression({ threshold: 1024 }));

// ---- security headers (one definition, shared with vercel.json: lib/securityHeaders.js; parity is tested) ----
const SH = require('./lib/securityHeaders');
app.use((req, res, next) => {
  res.set(SH.HEADERS);
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', SH.HSTS); // HTTPS only; never on local http
  next();
});
// API answers are per-user and must never be stored by a browser or CDN. Set before the body parsers and the CSRF check, so their
// 400/413/403 answers carry it too (ZAP "Re-examine Cache-control Directives", 2026-12-09).
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api/images', express.json({ limit: '4mb' }));
app.use(express.json({ limit: '1mb' }));

// ---- CSRF: state-changing API calls must carry our custom header and come from our own origin ----
app.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const o = req.headers.origin, host = o ? (() => { try { return new URL(o).host; } catch { return null; } })() : undefined; // "null" or garbage: not our origin (SEC-05)
    if (req.headers['x-requested-with'] !== 'eagle' || (o && host !== req.headers.host)) return next(new HttpError(403, 'Request blocked.'));
  }
  next();
});
// ---- rate limiting: per signed-in session (so a classroom behind one school IP is not blocked), per IP otherwise ----
const buckets = new Map();
setInterval(() => { const n = Date.now(); for (const [k, v] of buckets) if (n - v.at > 60000) buckets.delete(k); }, 30000).unref();
app.use('/api', (req, res, next) => {
  // Code-entry requests are bucketed per pending sign-in (otp_ch) instead of per IP, so a class signing in at once behind one school IP is not throttled.
  // That is safe because lib/otp.js has its own database-backed limits per account and per IP, and routes/auth.js adds a per-IP brake.
  // A per-session bucket is given only to a cookie this process has seen belong to a real, active session (A.isKnownSession). Anything
  // else, including a made-up cookie, counts against the IP's bucket, so a client cannot dodge the per-IP limit by inventing cookies (SEC-02).
  // The first request of a fresh session therefore counts once against its IP; every later one uses the session's own bucket.
  const raw = A.cookieOf(req, 'sid'), sid = A.isKnownSession(raw) ? raw : null, och = !sid && req.path.startsWith('/auth/otp/') ? A.cookieOf(req, 'otp_ch') : null;
  const key = sid ? 's:' + A.sha(sid).slice(0, 24) : och ? 'o:' + och.slice(0, 16) : 'i:' + req.ip, max = sid ? 900 : 120;
  const b = buckets.get(key); const now = Date.now();
  if (!b || now - b.at > 60000) { buckets.set(key, { n: 1, at: now }); return next(); }
  if (++b.n > max) return next(new HttpError(429, 'Too many requests. Slow down and try again shortly.'));
  next();
});

// ---- start-up: verify the database schema, then create the first administrator if there are no accounts. Requests wait for this. ----
// The newest migration this code needs. Starting new code on an older database would fail in confusing ways, so say exactly what to do.
const REQUIRED_MIGRATION = '20261209000000';
async function bootstrap() {
  const info = await dbCheck(); // throws a clear message if the migrations have not been applied
  if (!await db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(REQUIRED_MIGRATION)) throw new Error(`The database is missing migration ${REQUIRED_MIGRATION} (security hardening). Apply it first: npm run migrate (see docs/security/DEPLOYMENT_SECURITY_CHECKLIST.md).`);
  // The first administrator is NEVER created from hosting settings in production, and no password is ever printed: the school creates
  // its own owner account on the one-time setup page (lib/setup.js), protected by its own SETUP_TOKEN.
  // Local development and the automated tests only: ADMIN_EMAIL + ADMIN_PASSWORD create an owner on an empty database.
  if (process.env.NODE_ENV !== 'production' && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && !await db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
    const email = process.env.ADMIN_EMAIL.toLowerCase();
    await tx(async () => {
      const id = (await db.prepare("INSERT INTO users(email,name,role,pw_hash,must_change,is_owner,created) VALUES(?,?,'admin',?,0,1,?) ON CONFLICT DO NOTHING RETURNING id").run(email, 'Administrator', await A.hashPw(process.env.ADMIN_PASSWORD), Date.now())).lastInsertRowid;
      if (id) { await db.prepare('UPDATE school_settings SET setup_completed_at=?, setup_completed_by=? WHERE id=1 AND setup_completed_at IS NULL').run(Date.now(), id); await audit(null, 'system.bootstrap', 'user', id, { email, mode: 'development' }); }
    });
    log('info', 'development: created the owner account from ADMIN_EMAIL', { email });
  } else if (!await db.prepare("SELECT 1 FROM users WHERE status<>'deleted' LIMIT 1").get()) log('info', 'no accounts yet: open the portal and complete the one-time setup (#/setup)');
  return info;
}
// The start-up check is RETRIED. A single failure (the database slow or briefly unreachable while a serverless instance starts) used to be
// cached for the life of the process, so that instance answered 503 to every request even after the database was fine again.
// Now a failed check is run again on a later request, at most once every BOOT_RETRY_MS (default 5 s).
const BOOT_RETRY_MS = Math.max(1000, Number(process.env.BOOT_RETRY_MS) || 5000);
let ready = bootstrap(), bootFailedAt = 0;
const watchBoot = p => p.then(() => { bootFailedAt = 0; }, e => { bootFailedAt = Date.now(); log('error', 'start-up check failed', { err: e.message }); });
watchBoot(ready);
function whenReady() {
  if (bootFailedAt && Date.now() - bootFailedAt >= BOOT_RETRY_MS) { bootFailedAt = 0; ready = bootstrap(); watchBoot(ready); }
  return ready;
}
// Health check for load balancers and uptime monitors: proves the process is up AND the database answers. It says nothing else: the
// version and schema level are shown to administrators only (GET /api/admin/health), so they cannot be used to fingerprint the site (SEC-10).
app.get('/api/health', async (req, res) => {
  try { await db.prepare('SELECT 1').get(); res.json({ ok: true }); }
  catch (e) { log('error', 'health check failed', { err: e.message }); res.status(503).json({ ok: false }); }
});
// Everything below needs the database to be ready (an outage or a missing migration answers 503, not a hung request or a stack trace).
app.use('/api', (req, res, next) => whenReady().then(() => next(), () => next(new HttpError(503, 'The service is starting or the database is unavailable. Please try again in a moment.'))));
// ---- housekeeping without timers. Serverless hosts (Vercel) freeze a function between requests, so setInterval cannot be relied on there.
// Every API request may trigger the same idempotent sweeps the timers run, at most once per interval per process. They never delay the
// request (not awaited) and are safe to run concurrently with the timers or another instance (each one locks the rows it changes).
const lastRun = { expire: 0, sessions: 0 };
app.use('/api', (req, res, next) => {
  const now = Date.now();
  if (now - lastRun.expire > 15000) { lastRun.expire = now; ready.then(() => sweepExpired()).catch(e => log('error', 'sweep failed', { err: e.message })); }
  if (now - lastRun.sessions > 600000) { lastRun.sessions = now; ready.then(async () => { await A.sweepSessions(); await OTP.sweep(); await housekeeping(now); }).catch(e => log('error', 'housekeeping failed', { err: e.message })); }
  next();
});
// Old wrong-password counters (kept 1 day) and read notifications older than 180 days are removed. Unread ones and all exam data are kept.
async function housekeeping(now = Date.now()) {
  await db.prepare('DELETE FROM login_failures WHERE ts<?').run(now - 864e5);
  await require('./lib/support').expireDue(now); // support access ends on time even if nobody signs in
  await db.prepare('DELETE FROM notifications WHERE read_at IS NOT NULL AND created<?').run(now - 180 * 864e5);
}
app.get('/api/settings', async (req, res, next) => { try { res.json(await require('./lib/settings').get()); } catch (e) { next(e); } });
// (public settings: branding, time zone, terms; nothing secret)
app.use('/api/setup', require('./routes/setup'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/classes', require('./routes/classes'));
app.use('/api/students', require('./routes/students'));
app.use('/api/questions', require('./routes/bank'));
app.use('/api/images', require('./routes/images'));
app.use('/api/exams', require('./routes/exams'));
app.use('/api/student', require('./routes/student'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/academics', require('./routes/academics'));
app.use('/api/search', require('./routes/search'));
app.use('/api/insights', require('./routes/insights'));
app.use('/api', require('./routes/results')); // /dashboard, /exams/:id/results, /attempts/:id ...
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use('/katex', express.static(path.join(__dirname, 'node_modules/katex/dist'), { maxAge: '7d' })); // `npm run build` also copies it to public/katex for static hosting (Vercel)
// index.html (also served for "/") is revalidated on every visit so a deploy is picked up at once; the other files keep a short cache.
// (vercel.json's no-cache rule for "/" cannot win here: when Express answers, Express's own Cache-Control is the one sent.)
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m', setHeaders: (res, file) => { if (path.basename(file) === 'index.html') res.set('Cache-Control', 'no-cache'); } }));
// Anything else is a plain 404 from us, not Express's default page. That page replaced our CSP with its own "default-src 'none'"
// (dropping frame-ancestors, form-action, base-uri) and its "Cannot GET /x" text revealed the framework (ZAP 10055, 2026-12-09).
app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

// PostgreSQL / connection errors -> a safe, honest answer. Messages never contain SQL, table names or parameters (those stay in the server log).
const BAD_INPUT = new Set(['22P02', '22003', '22007', '22008', '22001', '22021', '23502', '23514']); // malformed / out-of-range value, NOT NULL or CHECK violation
const UNAVAILABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P02', '57P03', '53300', '53400', '08000', '08001', '08003', '08004', '08006', '40001', '40P01', '57014', '25P03']);
function dbFailure(e) {
  const c = e && e.code;
  if (BAD_INPUT.has(c)) return { status: 400, level: 'warn', message: 'Invalid request.' };
  if (c === '23505') return { status: 409, level: 'warn', message: 'That already exists.' };
  if (c === '23503') return { status: 409, level: 'warn', message: 'That item does not exist or is still in use.' };
  if (UNAVAILABLE.has(c) || /timeout exceeded when trying to connect|Connection terminated|connection timeout|too many clients/i.test(String(e && e.message))) return { status: 503, level: 'error', message: 'The database is temporarily unavailable or busy. Nothing was lost; please try again in a moment.' };
  return null;
}
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That request is too large.' });
  if (err instanceof SyntaxError && err.status === 400) return res.status(400).json({ error: 'Invalid request.' });
  const db_ = dbFailure(err); if (db_) { log(db_.level, 'database error', { req: req.id, method: req.method, path: req.originalUrl.split('?')[0], code: err.code, err: err.message }); return res.status(db_.status).json({ error: db_.message, ...(db_.status === 503 ? { retry: true } : {}) }); }
  log('error', 'unhandled error', { req: req.id, method: req.method, path: req.originalUrl.split('?')[0], err: err.message, stack: String(err.stack || '').split('\n').slice(1, 4).join(' | ') }); // details stay in the server log only
  res.status(500).json({ error: 'Something went wrong on the server. Your data was not lost; please try again.', error_id: req.id });
});

function start(port = PORT) {
  const srv = app.listen(port, () => console.log(`Eagle Labs Exam Portal ${VERSION} running on http://localhost:${srv.address().port}`));
  let sweeping = false; // never let two sweeps of this process overlap if the database is slow
  const timers = [setInterval(async () => { if (sweeping) return; sweeping = true; try { await ready; await sweepExpired(); } catch (e) { log('error', 'sweep failed', { err: e.message }); } finally { sweeping = false; } }, 15000)];
  timers.push(setInterval(async () => { try { await ready; await A.sweepSessions(); } catch (e) { log('error', 'session sweep failed', { err: e.message }); } }, 600000)); // expired sign-in sessions
  timers.push(setInterval(async () => { try { await ready; await OTP.sweep(); } catch (e) { log('error', 'otp sweep failed', { err: e.message }); } }, 60000)); // expired codes and old rate-limit counters
  timers.push(setInterval(async () => { try { await ready; await housekeeping(); } catch (e) { log('error', 'housekeeping failed', { err: e.message }); } }, 3600000));
  timers.forEach(t => t.unref()); return srv;
}
if (require.main === module) {
  const srv = start(); let closing = false;
  // Report the email-verification setup once, and (if enforced) prove the Gmail login works NOW rather than at the first sign-in.
  ready.then(async () => {
  const rep = await OTP.startupReport(); log('info', 'email verification', rep);
  if (rep.mode !== 'off' && rep.mail_configured) mailer.verify().then(v => log(v.ok ? 'info' : 'error', v.ok ? 'smtp login verified' : 'smtp check FAILED: verification emails will not be delivered', v.ok ? {} : { kind: v.kind })).catch(() => {});
  }).catch(() => { log('error', 'not starting: the database is not ready (see the message above). Run `npm run migrate` and check DATABASE_URL.'); process.exitCode = 1; });
  // Graceful shutdown (deploys, restarts): stop taking new requests, let in-flight saves and submissions finish, close the database connections, exit.
  const stop = sig => {
    if (closing) return; closing = true; log('info', 'shutting down', { signal: sig });
    const idle = setInterval(() => srv.closeIdleConnections?.(), 300);
    srv.close(async () => { clearInterval(idle); mailer.close(); try { await dbClose(); } catch (e) { log('error', 'db close failed', { err: e.message }); } log('info', 'stopped cleanly'); process.exit(0); });
    setTimeout(() => { log('error', 'forced exit after 15s'); process.exit(1); }, 15000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
  process.on('unhandledRejection', e => log('error', 'unhandled rejection', { err: String(e?.message || e) }));
}
// Vercel (zero-config Express) imports this file and uses the exported app as one serverless function. Keep `app` and `start`
// available as properties so the test-suite and `node server.js` keep working: exporting a bare app used to break both.
module.exports = Object.assign(app, { app, start });
