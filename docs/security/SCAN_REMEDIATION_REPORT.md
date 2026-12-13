# External Scan Remediation Report — Eagle Labs Exam Portal

**Target:** `https://exam-portal.buildwitheagle.com.et` (Vercel; Express API; Supabase Postgres)
**Scans:** HostedScan bundle of 2026-12-09: OWASP ZAP passive, OpenVAS, SSLyze, Nmap, plus the HostedScan summary report.
**Branch:** `scan-remediation` (from `origin/main` at `6cd821c`). Merged to `main` as PR #3 (merge commit `35226a1`) and deployed to production by Vercel on 2026-12-13. Live results are in section 8b.
**Date of fixes:** 2026-12-13.

> This report does **not** claim the portal is completely secure. It covers the findings in the five supplied scan reports, a re-check of the
> repository against the earlier audit (`SECURITY_AUDIT.md`, `VULNERABILITY_REGISTER.md` SEC-01 … SEC-15), and the tests listed below.

---

## 1. Executive summary

The five scans together report **0 Critical, 0 High, 2 Medium, 4 Low** and a set of informational log entries. TLS is in good shape:
- TLS 1.2 and 1.3 only;
- every cipher suite has forward secrecy;
- post-quantum key exchange is offered;
- no known TLS vulnerabilities.

Only ports 80 (redirects to HTTPS) and 443 are open.

The two Medium findings were both reproduced live and both have application-side root causes. Both are fixed in code, with regression tests:

- **SCAN-01**: unknown paths (`/robots.txt`, `/sitemap.xml`, `/.env` …) fell through to Express's built-in 404 page.
  - That page replaced our full Content-Security-Policy with `default-src 'none'`, dropping `frame-ancestors`, `form-action` and `base-uri`.
  - Its body (`Cannot GET /x`) also revealed the framework.
- **SCAN-02**: Vercel's CDN adds `Access-Control-Allow-Origin: *` to static files. `vercel.json` now overrides it with the site's own origin, and this is **confirmed on production** (section 8b).

Three lower findings are also fixed:
- **SCAN-04**: `index.html` was cached for 5 minutes.
- **SCAN-05**: some API error answers lacked `no-store`.
- **SCAN-06**: two headers that OpenVAS recommends were missing.

The rest are informational, platform-level (Vercel network and TLS termination), or false positives. Each one below says why.

No new vulnerabilities were found in authentication, RBAC, RLS, exam integrity or API access control since the earlier audit. **SEC-15
(production settings) is still NOT VERIFIED**, because it needs the Vercel and Supabase dashboards, which this review cannot access.

## 2. Every scan finding, traced to its fix

Severity columns: **Scanner** = what the tool said; **Assessed** = our rating for this deployment.

| ID | Finding | Source (rule / NVT) | Instances / evidence | Scanner | Assessed | Classification | Status |
|---|---|---|---|---|---|---|---|
| SCAN-01 | CSP: Failure to Define Directive with No Fallback | ZAP 10055, CWE-693; HostedScan "Medium" | `/robots.txt`, `/sitemap.xml` → Express default 404 with `CSP: default-src 'none'` and body `Cannot GET /robots.txt`; reproduced live 2026-12-13 also for `/.env`, `/server.js` | Medium | Low | Confirmed configuration weakness | **Fixed — Verified locally and on production** |
| SCAN-02 | Cross-Domain Misconfiguration | ZAP 10098, CWE-264; HostedScan "Medium" | `Access-Control-Allow-Origin: *` on `/eagle-loader.css`, `/eagle-loader.js`, `/img/emblem.png`, `/noscript.css`, `/style.css` (Vercel CDN default; the Express server never sends ACAO) | Medium | Low | Configuration weakness (public, cookie-less files) | **Fixed — Verified on production** |
| SCAN-03 | Strict-Transport-Security Header Not Set | ZAP 10035, CWE-319; HostedScan "Low" | `/core.js`, `/eagle-loader.css`, `/eagle-loader.js`, `/style.css`, `/tz.js`: every instance is an **HTTP 304 Not Modified** from Vercel's CDN, which drops custom headers on 304s. All 200 responses carry HSTS (OpenVAS "HSTS Detection" confirms on both IPs). | Low | Informational | False positive / platform behaviour | **Not app-fixable — documented** |
| SCAN-04 | Re-examine Cache-control Directives | ZAP 10015 | `/` sent `Cache-Control: public, max-age=300` (Express `express.static` `maxAge: '5m'`; the `no-cache` rule for `/` in `vercel.json` is overridden when Express answers). `/api/auth/me`, `/api/setup/status` were already `no-store`. | Informational | Low | Configuration weakness (stale app after deploy; no sensitive data) | **Fixed — Verified locally and on production** |
| SCAN-05 | Retrieved from Cache | ZAP 10050 | `Age` on `/`, `/eagle-loader.js`, `/noscript.css`, `/robots.txt`, `/sitemap.xml`: all public and identical for every visitor. Related-component re-check found the CSRF 403, malformed-JSON 400 and oversized-body 413 answers of `/api` were **not** `no-store` (the header was only set after the CSRF check). | Informational | Low | Informational + related weakness found on re-check | **Fixed — Verified locally and on production** |
| SCAN-06 | HTTP Security Headers Detection (missing headers log) | OpenVAS 1.3.6.1.4.1.25623.1.0.112081, both IPs | Port 443: `X-Permitted-Cross-Domain-Policies`, `X-XSS-Protection` missing → added (`none`, `0`). Not added: `Expect-CT`, `Public-Key-Pins`, `Feature-Policy` (deprecated / replaced by `Permissions-Policy`, which is set), `Sec-Fetch-*` (request headers, not response headers), `Document-Policy` (experimental, no security effect). Port 80: the list is the edge's HTTP→HTTPS 308 redirect, which carries no page. | Log | Informational | Informational recommendation | **Fixed (2 headers) — Verified locally and on production**; rest N/A |
| SCAN-07 | TCP Timestamps Information Disclosure | OpenVAS 1.3.6.1.4.1.25623.1.0.80091 (CVSS 2.6), both IPs; HostedScan "Low" | Vercel edge TCP stack reveals uptime estimate | Low | Low | Configuration weakness of the hosting platform | **Accepted — not app-fixable** |
| SCAN-08 | Open TCP ports 80, 443 | Nmap (64.29.17.1, all other 998 ports filtered); HostedScan "Low" ×2 | Expected web ports; 80 → 308 to HTTPS | Low | Informational | Expected / informational | **No action** |
| SCAN-09 | TLS configuration notes | SSLyze; OpenVAS cipher / renegotiation / version / cert NVTs | Only 2 SCTs (Chrome policy suggests 3 for long certificates), no OCSP stapling, no Must-Staple; AES-128-GCM reported as "medium" (OpenVAS' 10-year horizon rule). **No vulnerabilities**: no Heartbleed, ROBOT, CCS injection, compression, insecure renegotiation, TLS < 1.2. Let's Encrypt YR1 certificate valid 2026-11-21 → 2027-02-19. | Info | Informational | Informational (Vercel-managed TLS) | **No action — platform-managed** |
| SCAN-10 | `Server: Vercel` banner; HPKP missing; "host returns 30x for non-existent file"; OS unknown; traceroute; CPE / service inventory | OpenVAS log NVTs, both IPs | Platform banner (no version); HPKP is deprecated and dangerous; the 30x is the HTTP→HTTPS redirect on port 80 | Log | Informational | Informational / non-applicable | **No action** |
| — | ZAP passed rules | ZAP | Cookies (HttpOnly/Secure/SameSite), XSS, info leaks in URLs/comments, mixed content, anti-CSRF, SRI, vulnerable JS libraries, CSP presence, X-Frame-Options, X-Content-Type-Options, server/X-Powered-By leaks, etc. all passed | — | — | — | Recorded |

OpenVAS scanned two Vercel edge addresses (64.29.17.1 and 64.29.17.65). Its results for the two are identical. SSLyze saw a third (216.198.79.65).

## 3. Severity summary

| Severity (assessed) | Fixed | Documented / accepted | Total |
|---|---|---|---|
| Critical | 0 | 0 | 0 |
| High | 0 | 0 | 0 |
| Medium | 0 | 0 | 0 |
| Low | 4 (SCAN-01, 02, 04, 05) | 1 (SCAN-07) | 5 |
| Informational | 1 (SCAN-06) | 4 (SCAN-03, 08, 09, 10) | 5 |

The two ZAP Mediums are assessed Low here because:
- the missing directives were only missing on a page with no content, scripts or forms;
- the `*` CORS header was only on public, cookie-less files, which a cross-origin page cannot read with credentials.

They were still fixed as root causes.

## 4. Root causes

- **SCAN-01:** `server.js` had no final catch-all handler. Express's `finalhandler` produced the 404 and overwrote `Content-Security-Policy` itself.
- **SCAN-02:** Vercel adds `Access-Control-Allow-Origin: *` to static files it serves itself unless the project sets the header.
- **SCAN-03:** The CDN omits custom headers on 304 responses. The app cannot change this.
- **SCAN-04:** `express.static(..., { maxAge: '5m' })` applied to `index.html` too. On Vercel, a header that the function sets takes precedence over the `vercel.json` rule for the same path.
- **SCAN-05 (related):** `Cache-Control: no-store` was set at the end of the CSRF middleware. Requests that the body parsers or the CSRF check rejected never reached it.
- **SCAN-06:** Two optional headers were not in `lib/securityHeaders.js`.

## 5. Files affected

| File | Change |
|---|---|
| `server.js` | `/api` `no-store` middleware moved before the body parsers and the CSRF check; `index.html` served `no-cache`; final plain-text 404 handler |
| `lib/securityHeaders.js` | `X-Permitted-Cross-Domain-Policies: none`, `X-XSS-Protection: 0` |
| `vercel.json` | the same two headers (parity is tested); `Access-Control-Allow-Origin` override for static paths |
| `public/robots.txt` | **new**: `Disallow: /api/` (stops 404 noise; it is *not* a security control) |
| `tests/security-scan.test.js` | **new**: 6 regression tests, one per fixed finding |
| `docs/security/SCAN_REMEDIATION_REPORT.md` | **new**: this report |
| `docs/security/VULNERABILITY_REGISTER.md`, `DEPLOYMENT_SECURITY_CHECKLIST.md` | scan findings and post-deploy checks added |

No database changes and **no migration**. No new dependencies. No UI changes.

## 6. Changes in detail

1. **Own 404 for non-API paths.**
   - `app.use((req, res) => res.status(404).type('text/plain').send('Not found'))` runs after the static files. The security-headers middleware has already set the full header set, so nothing overwrites it.
   - The body names nothing. API 404s are unchanged: JSON `{"error":"Not found"}`.
2. **`robots.txt`.** A real file, so crawlers and scanners get a 200 and not a 404.
3. **CORS on the CDN.** A second `vercel.json` header block for `/((?!api/).*)` sets `Access-Control-Allow-Origin: https://exam-portal.buildwitheagle.com.et`.
   - The portal never needs cross-origin reads, so this changes nothing for real users: same-origin requests ignore the header.
   - Express itself still sends no CORS headers at all (tested, including preflights).
4. **`index.html` → `no-cache`.** Through `express.static`'s `setHeaders`. Other static files keep `public, max-age=300`, and KaTeX keeps 7 days.
5. **API `no-store` first.** Every `/api` answer, error or not, carries `Cache-Control: no-store`.
6. **Two headers.** `X-Permitted-Cross-Domain-Policies: none` and `X-XSS-Protection: 0` are now in the single header definition, mirrored in `vercel.json`. The existing parity test enforces that the two stay identical.

## 7. Verification methods

- **Regression tests** (`tests/security-scan.test.js`) against a local server and a disposable local PostgreSQL test database. No real accounts or student records were used.
  - The tests were also run against the **unfixed** code from `origin/main`: all 6 fail there, so they really detect each problem.
- **Full suites:** unit and integration tests, and browser e2e tests (Playwright, Chromium). The e2e run includes `headers-sweep.e2e.js`, which visits every page for every role and asserts zero CSP violations.
- **Static checks:** `npm run check` (parse, CSP-safety, secret patterns, migration registry), `npm run build`, `npm audit`.
- **Live evidence:** read-only `curl` GETs of public URLs only, to reproduce SCAN-01, 02 and 04. No active or intrusive testing was run against production.
- **Not available:** the project has no TypeScript or ESLint configuration, so there was no type-check or ESLint run. `npm run check` is the project's lint step.

## 8. Test results (2026-12-13, branch `scan-remediation`)

| Check | Result |
|---|---|
| `tests/security-scan.test.js` (new) | 6 / 6 pass; **0 / 6 against the unfixed code** |
| `npm test` (all unit and integration) | **269 / 269 pass** (was 263; +6 new) |
| `npm run test:e2e` (browser, incl. CSP sweep) | **22 / 22 pass** |
| `npm run check` | passed: 111 JS files parse, 6 migrations registered, front end CSP-safe, no secrets found |
| `npm run build` | passed |
| `npm audit` | 0 vulnerabilities |
| Secret scan of the diff | no credentials, keys or connection strings |

## 8b. Live production results (2026-12-13, after deploy of `35226a1`)

These were read-only checks: plain `curl` GETs of public URLs and a headless browser on the public pages. There were no sign-ins, no form submissions and no active or intrusive tests.

| Check | Result |
|---|---|
| SCAN-01: `/sitemap.xml`, `/.env` | `404`, `text/plain`, body `Not found`, full CSP including `frame-ancestors 'none'` ✅ |
| SCAN-01: `/robots.txt` | `200`, `Disallow: /api/` ✅ |
| SCAN-02: `/style.css`, `/eagle-loader.js`, `/noscript.css`, `/img/emblem.png`, `/`, the 404s | `access-control-allow-origin: https://exam-portal.buildwitheagle.com.et`; no longer `*` ✅ |
| SCAN-04: `/` | `cache-control: no-cache` (was `public, max-age=300`) ✅ |
| SCAN-05: `/api/health`, `/api/nope` (401) | `cache-control: no-store`; no CORS header ✅ |
| SCAN-06: all of the above | `x-permitted-cross-domain-policies: none`, `x-xss-protection: 0` ✅ |
| HSTS on every 200 / 404 checked | `max-age=31536000; includeSubDomains; preload` ✅ |
| Headless Chromium, `#/` and `#/login`, desktop and iPhone 13 | 0 console errors, 0 page errors, `crossOriginIsolated` true ✅ |

Not checked on production: signed-in pages (no production sign-in is used in testing; the owner checks one page per role by hand).
Re-run the HostedScan bundle to confirm from the scanners' side.

## 9. Remaining risks and blockers

| Item | Why it remains | What is needed |
|---|---|---|
| SCAN-03 HSTS on 304s | Vercel CDN behaviour | None from the app. HSTS is on every 200, and browsers keep the policy for a year. |
| SCAN-07 TCP timestamps | Vercel network stack | Accept (CVSS 2.6) |
| SCAN-09 SCT count / OCSP stapling | Vercel-managed certificates | Accept. Revisit if Vercel offers stapling. |
| SEC-15 production settings | No dashboard access from this review | Owner to confirm in Vercel: `TRUST_PROXY=1`, `NODE_ENV=production` (live HSTS shows this one is set), no `COOKIE_INSECURE`. In Supabase: backups / PITR, a separate dev database, 2FA on owner accounts. |
| SEC-03 rate limiting on serverless | In-memory buckets reset per instance (security limits live in the DB) | Optional: Vercel firewall / rate-limit rule |
| SEC-13 client-reported focus events | Browser cannot be trusted for proctoring | Accepted limitation (documented) |

## 10. Continuous monitoring recommendations

- Re-run the same HostedScan bundle after the deploy, then monthly and after every infrastructure change. Compare against this table.
- Add `tests/security-scan.test.js` and `tests/security-headers.test.js` to CI as required checks.
- Run `npm audit` on every PR, and use Dependabot or Renovate for `express`, `pg`, `nodemailer`, `katex`, `compression`.
- Weekly review of the audit log (`auth.login_failed` bursts, `auth.password_change_locked`, `support.*`, `setup.*`), and of Vercel function error rates.
- Watch certificate renewal (Let's Encrypt, 90 days; the current one expires 2027-02-19). Vercel renews automatically, so alert if `notAfter` is < 14 days away.
- Keep the HSTS preload decision manual (see `HEADERS_HARDENING_REPORT.md`): preload applies to the whole registrable domain.

## Safe deployment instructions

1. Review the branch diff (`server.js`, `vercel.json`, `lib/securityHeaders.js`, `public/robots.txt`, tests, docs).
2. Push the branch and open a pull request. **Only on the owner's explicit go-ahead.**
3. Let Vercel build the **preview** deployment. On the preview, check:
   - `/`, `#/login` and one signed-in page per role load with no console errors;
   - `/nope` returns `Not found` with the full CSP;
   - `/robots.txt` returns 200.
4. Merge to `main` **outside exam hours**. There is no migration, so the order does not matter, and rollback is the previous deployment in Vercel (Deployments → previous → Promote).
5. After deploy, run the read-only checks in `DEPLOYMENT_SECURITY_CHECKLIST.md` section G, then re-run the HostedScan bundle.
