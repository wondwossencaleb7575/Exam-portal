# Security headers hardening report: CSP, HSTS, SRI, COEP

| | |
|---|---|
| Date | 2026-12-09 |
| Scope | The four recommendations of the external header assessment: strict CSP (no inline styles), HSTS with preload, Subresource Integrity, Cross-Origin-Embedder-Policy |
| Branch | `security-headers` (local, **not pushed, not deployed**) |
| Environment tested | Local only: Express server + local PostgreSQL 16 with throw-away test accounts, headless Chromium (desktop 1280×860, iPhone 13, Pixel 7). No production data, no real accounts, no scanning of any external system. |

**Status legend.**
- **IMPLEMENTED** means the code change is made.
- **TESTED** means it was verified by a test that was actually run, with the result below.
- **PENDING** means it needs an action outside this sandbox (deploy, DNS or dashboard access, owner approval).
- **NOT APPLICABLE** means it doesn't apply to this architecture, with the reason given.

## Summary

| # | Recommendation | Status |
|---|---|---|
| 1 | Remove `'unsafe-inline'` from `style-src` | **IMPLEMENTED, TESTED** (local). Live: **PENDING** deploy |
| 2 | Remove `data:` from `style-src` | **NOT APPLICABLE**: `data:` was never in `style-src`. It is only in `img-src`, for one SVG icon. Asserted by test. |
| 3 | No wildcards in the CSP | **TESTED**: there were none, and a test now fails if one appears |
| 4 | Nonces or hashes for legitimate inline styles | **NOT APPLICABLE**: no inline styles remain (see §5) |
| 5 | Tighten the other directives (`default-src`, `object-src`, `frame-src`, `base-uri` …) | **IMPLEMENTED, TESTED** |
| 6 | HSTS `max-age=31536000; includeSubDomains; preload` | **IMPLEMENTED, TESTED** (local, production mode). Live: **PENDING** deploy |
| 7 | HTTP → HTTPS redirect on the portal host | **TESTED** (live, one read-only request: `308` to `https://`) |
| 8 | Preload eligibility of the registrable domain `buildwitheagle.com.et` | **PENDING**: can't be checked from this sandbox (§6) |
| 9 | Submission to hstspreload.org | **PENDING, deliberately not done**. Owner decision after §6 is verified. |
| 10 | SRI (SHA-384 + `crossorigin="anonymous"`) on third-party scripts and styles | **NOT APPLICABLE**: there are none. Guard **IMPLEMENTED, TESTED** (§7). |
| 11 | COEP | **IMPLEMENTED, TESTED**: `require-corp`, page is `crossOriginIsolated` |
| 12 | COOP / CORP alongside COEP | **IMPLEMENTED, TESTED**. CORP was missing on Vercel-served static files and is now added. |
| 13 | Mozilla Observatory, securityheaders.com, SSL Labs | **PENDING**: only meaningful after a deploy; needs owner approval |
| 14 | OWASP ZAP (active scan) | **PENDING**: only against an authorised staging deployment, never production |

## 1. Original security weaknesses identified

| Ref | Weakness | Where | Real risk |
|---|---|---|---|
| H-1 | `style-src 'self' 'unsafe-inline'` | `server.js`, `vercel.json` | If an HTML-injection bug were ever found, injected markup could carry CSS. That enables CSS-based data exfiltration (attribute selectors + background URLs, which `img-src 'self'` already limits), UI redressing, and hiding or faking parts of an exam. No injection was found in the earlier audit, so this was defence in depth (register SEC-14). |
| H-2 | `default-src 'self'` instead of `'none'` | same | Fetch types the app never uses (media, workers, manifests, frames) were allowed from the origin instead of refused. |
| H-3 | No `object-src` / `frame-src`; `base-uri 'self'` | same | `object-src` fell back to `'self'`. A `<base>` tag pointing at the own origin was still allowed. |
| H-4 | HSTS without `preload` | same | No preload-format header; see §6 for why the token alone changes little on a subdomain. |
| H-5 | No Cross-Origin-Embedder-Policy | same | The page wasn't cross-origin isolated, so it had weaker process isolation against Spectre-class side channels. |
| H-6 | Static files served by Vercel's CDN had **no CORP**, unlike the API | `vercel.json` | Other sites could embed the portal's scripts, styles and images. The two header sets had silently drifted. |
| H-7 | Two hand-maintained copies of the policy | `server.js`, `vercel.json`, test stub | Copies drift (H-6 is the proof). Some tests checked a copy, not what is sent. |
| H-8 | 162 static `style=""` attributes, 8 dynamic ones, and one `<style>` element in the front end | `public/*.js`, `index.html` | The reason `'unsafe-inline'` couldn't simply be removed: forcing the strict policy produced **993 CSP violations** across the app (measured, §10). |

## 2. Changes implemented

1. **One definition of the headers.**
   - `lib/securityHeaders.js` is the only place the policy is written.
   - `server.js` sends it on every response (pages, static files, API).
   - `vercel.json` carries byte-identical values for the files Vercel's CDN serves itself.
   - `tests/security-headers.test.js` fails if the two ever differ, and the e2e test stub now uses the real module.
2. **Inline styles removed without changing the design.**
   - **162 static `style=""` attributes** became utility classes, one per declaration, named `u-<property>-<value>` (120 rules at the top of `public/style.css`). 160 were converted by a codemod and 2 by hand.
   - The utilities are `!important`, so they keep the priority the inline styles had. They sit *first* in the file, so the existing `!important` rules (`[hidden]`, print) still beat them, exactly as they beat inline styles.
   - **8 dynamic styles**:
     - Meter, progress and bar sizes became `data-w` / `data-h`.
     - The chart legend colour became `data-bg`.
     - Up/down colours, the import-row border and the lifecycle-button colours became classes.
     - `applyStyleData` in `public/core.js` applies `data-w`, `data-h` and `data-bg` through the CSSOM (allowed by CSP). It accepts only three properties: width and height as a number clamped to 0–100 %, and background as a `var(--token)` or hex colour. Injected markup therefore cannot pass arbitrary CSS through it.
     - A `MutationObserver` applies them to everything rendered, before paint.
   - **The `<noscript><style>`** became `<link rel="stylesheet" href="/noscript.css">`.
3. **Tighter CSP**: `default-src 'none'`, explicit `object-src 'none'`, `frame-src 'none'`, `base-uri 'none'` (the app uses no `<base>`).
4. **HSTS** gains `preload` (production only; never sent over local HTTP).
5. **COEP `require-corp`** added. COOP `same-origin` is kept, and CORP `same-origin` is now also sent on CDN-served files.
6. **Regression guards** in `npm run check`, so the front end can't drift back. It now rejects:
   - any `style=""` attribute, `<style>` element or `setAttribute('style')`;
   - a `<script>` or `<link>` element created at run time;
   - any inline script or style in `index.html`;
   - any script or stylesheet loaded from another origin **without** `integrity="sha384-…"` and `crossorigin="anonymous"`.

   Each rule was proven to fire by planting a violation, then removing it.

## 3. Files modified

| File | Change |
|---|---|
| `lib/securityHeaders.js` (new) | The single policy definition, with the rationale for each directive |
| `server.js` | Sends `lib/securityHeaders.js` (replaces the inline copy) |
| `vercel.json` | Same values: strict CSP, CORP and COEP added, HSTS with `preload` |
| `public/style.css` | 120 `u-` utility rules (top of file) |
| `public/noscript.css` (new) | Styles for the JavaScript-off message |
| `public/index.html` | `<noscript>` uses the stylesheet instead of `<style>` / `style=""` |
| `public/core.js` | `applyStyleData` + observer; meter, legend and notification markup |
| `public/admin.js`, `analytics.js`, `otp.js`, `platform.js`, `questionImport.js`, `student.js`, `students.js`, `teacher.js` | `style=""` → classes / `data-*` (no behaviour change) |
| `scripts/check.js` | Style, dynamic-element and SRI guards |
| `tests/security-headers.test.js` (new) | Policy strictness, vercel.json parity, headers really sent on every response type, HSTS only in production |
| `tests/e2e/headers-sweep.e2e.js` (new) | Real-browser sweep of every page for every role (§10) |
| `tests/security-input.test.js`, `tests/eagle-loader-browser/stub-server.js` | Read the real policy instead of a copy |
| `docs/security/VULNERABILITY_REGISTER.md`, `API_SECURITY.md`, `SECURITY_AUDIT.md`, `DEPLOYMENT_SECURITY_CHECKLIST.md` | SEC-14 closed; header description; post-deploy checks |

No database, authentication, API or route logic was changed.

## 4. Headers before and after

"Before" is what production sends today: one read-only request to `https://exam-portal.buildwitheagle.com.et/`, plus `server.js` and `vercel.json` at `origin/main`. "After" is what the `security-headers` branch sends; the test in §10 asserts it on every response type.

| Header | Before | After |
|---|---|---|
| Content-Security-Policy | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` | `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` |
| Strict-Transport-Security | `max-age=31536000; includeSubDomains` | `max-age=31536000; includeSubDomains; preload` (production only) |
| Cross-Origin-Embedder-Policy | none | `require-corp` |
| Cross-Origin-Opener-Policy | `same-origin` | `same-origin` (unchanged) |
| Cross-Origin-Resource-Policy | `same-origin` on the API only; **missing** on CDN-served static files | `same-origin` everywhere |
| X-Content-Type-Options | `nosniff` | unchanged |
| X-Frame-Options | `DENY` | unchanged (kept for old browsers; `frame-ancestors 'none'` is the modern control) |
| Referrer-Policy | `same-origin` | unchanged |
| Permissions-Policy | `camera=(), microphone=(), geolocation=()` | unchanged |

## 5. CSP configuration and rationale

| Directive | Value | Why |
|---|---|---|
| `default-src` | `'none'` | Deny by default: anything not listed below (media, workers, manifests, prefetch) is refused |
| `script-src` | `'self'` | Own files only. No inline script, no `eval`, no CDN. Already true before; now also guarded by `npm run check`. |
| `style-src` | `'self'` | Own stylesheets only. No inline `<style>`, no `style=""`, no `data:` stylesheets. Dynamic values go through the CSSOM. |
| `img-src` | `'self' data:` | Own and uploaded images are same-origin. `data:` is needed for the SVG icon in `style.css` and for previewing an image before upload (`FileReader` in `teacher.js`). Images can't run code. |
| `font-src` | `'self'` | KaTeX fonts from `/katex/fonts` |
| `connect-src` | `'self'` | The portal's own API only |
| `object-src`, `frame-src`, `frame-ancestors` | `'none'` | No plugins; no frames in or out (clickjacking) |
| `base-uri` | `'none'` | The app uses no `<base>`, so an injected one can never re-point relative URLs |
| `form-action` | `'self'` | Forms can only submit to the portal |

**Why not nonces or hashes?** Once the inline styles were gone, nothing was left to allow, and a policy with no exceptions is stronger than one with nonces.
- Nonces would also need every HTML response rendered per request, but `index.html` is a static file on Vercel's CDN.
- Hashing `style=""` attributes needs `'unsafe-hashes'`, which weakens the policy.

**KaTeX:** the old register entry (SEC-14) assumed KaTeX needed `'unsafe-inline'`. It doesn't. KaTeX sets sizes through `element.style`, which CSP allows. The sweep renders fractions, integrals, sums and roots on the student result page with zero violations, and the screenshot is pixel-identical to the old policy (§10).

## 6. HSTS configuration and preload eligibility

**Configured:** `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`. It is sent only when `NODE_ENV=production` (from Express) and by Vercel for static files; Vercel serves only HTTPS.

**Verified (read-only, live):**
- `http://exam-portal.buildwitheagle.com.et/` → `308 Permanent Redirect` → `https://exam-portal.buildwitheagle.com.et/`.
- HTTPS answers `200`, with HSTS `max-age=31536000; includeSubDomains` (the pre-change value).

**Why the `preload` token on this host alone changes almost nothing:**
- The preload list works on the **registrable domain**. `com.et` is a public suffix, so that is `buildwitheagle.com.et`, not `exam-portal.buildwitheagle.com.et`.
- hstspreload.org only accepts a submission when the **apex** `https://buildwitheagle.com.et/` itself sends HSTS with `max-age ≥ 31536000`, `includeSubDomains` and `preload`.
- The apex must also redirect HTTP to HTTPS on the same host first, and **every** subdomain (including `www`) must serve valid HTTPS.

The token here is harmless and states intent, but it doesn't make browsers preload anything.

**PENDING: couldn't be verified from this sandbox.** `buildwitheagle.com.et` and `www.buildwitheagle.com.et` are outside its network allowance. Please run these yourself (read-only):
```bash
curl -sI http://buildwitheagle.com.et/
```
```bash
curl -sI https://buildwitheagle.com.et/
```
```bash
curl -sI https://www.buildwitheagle.com.et/
```
Also list **every** DNS record under the domain (portfolio, mail web UI, staging, old projects…). Each one must serve valid HTTPS forever.

**Implications of preloading the domain (read before submitting):**
- It is built into browsers: Chrome, Firefox, Safari and Edge ship the list. Every subdomain, present and **future**, becomes HTTPS-only in those browsers, with no click-through on certificate errors.
- A subdomain that ever needs plain HTTP becomes unreachable: an intranet tool, a device admin page, a third-party service on a CNAME that doesn't support HTTPS, a captive portal.
- **Removal is slow.** It goes through hstspreload.org/removal, ships with browser releases (weeks to months), and users on old browsers keep the entry far longer. Removing the `preload` token from the header does **not** take the domain off the list.

**Recommendation:** don't submit yet. Submit only once you confirm that:
1. the apex and `www` redirect to HTTPS and send the full header;
2. every subdomain in DNS serves valid HTTPS;
3. the domain is likely to stay owned and HTTPS-only for years.

Until then, the per-host HSTS already protects returning portal users.

## 7. SRI implementation details

Inventory of everything `index.html` loads:
- `/eagle-loader.css`, `/style.css`, `/katex/katex.min.css`
- `/tz.js`, `/eagle-loader.js`, `/katex/katex.min.js`, `/katex/contrib/auto-render.min.js`, `/core.js`, `/platform.js`, `/otp.js`, `/student.js`, `/teacher.js`, `/students.js`, `/questionImport.js`, `/analytics.js`, `/admin.js`
- `/img/emblem.png`

**Every one is same-origin.** There is no CDN, analytics, font service or third-party widget, and nothing is created at run time.

- **Third-party SRI: NOT APPLICABLE.** No resource exists to protect, and no integrity hash was invented.
- **First-party SRI: deliberately not added.** SRI protects against a *third party* changing a file. For files served by the same origin as the page, whoever could change the file could also change the HTML holding its hash, so the security gain is nil. Meanwhile, a stale hash after any edit silently blocks the script and breaks the app; the risk the task asks to avoid.
- **KaTeX integrity** comes from npm: `package-lock.json` pins the exact version and its `sha512` integrity, `npm ci` verifies it, and `scripts/build.js` copies it into `public/katex`.
- **Guard (IMPLEMENTED, TESTED):** `npm run check` fails if `index.html` ever loads a script or stylesheet from another origin without `integrity="sha384-…"` and `crossorigin="anonymous"`, or if code creates `<script>`/`<link>` elements at run time. `tests/security-headers.test.js` asserts that all of them are same-origin today. If a CDN is ever added, take the hash from the provider's published SRI value (or `openssl dgst -sha384 -binary file | openssl base64 -A` on the exact pinned file), never from memory. Then pin the version in the URL so the hash can't be silently invalidated.
- **Bundles:** the app has no bundler; files are served as written. So there is nothing to automate. If one is introduced later, generate the hashes in the build step (for example `webpack-subresource-integrity`) together with the HTML that references them.

## 8. COEP implementation and selected policy

- **Selected: `Cross-Origin-Embedder-Policy: require-corp`**, with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin`.
- **Why `require-corp` over `credentialless`:**
  - Every subresource is same-origin, so `require-corp` costs nothing, and the page becomes `crossOriginIsolated` (verified in Chromium).
  - `credentialless` only helps pages that load third-party no-CORS resources (none here).
  - `credentialless` is not supported in Safari, which many students use on iPhones.
- **Future impact:** any future embed (YouTube, external images, a font CDN, analytics) will be **blocked** until it sends CORP/CORS. That is by design, and the CSP would block it too. Adding one needs a deliberate change to `lib/securityHeaders.js`, SRI, and a re-run of the sweep.
- Blob downloads (CSV/PDF exports) and `data:` image previews are unaffected (tested).

## 9. Compatibility issues discovered

1. **993 CSP violations** under the strict policy, all from `style-src-attr` (inline `style=""`); 16 distinct sources. All were resolved; 0 remain.
2. **`[hidden]{display:none!important}` vs `!important` utilities.** Placed at the end of the file, a display utility would have beaten `[hidden]` (same specificity, later wins) and shown hidden elements. Fixed by putting the utilities first. Display utilities were also checked against the print rules (`button{display:none!important}`): none are on print-hidden elements.
3. **The `<noscript>` block** used both `<style>` and `style=""`. Fixed with `/noscript.css` (tested with JavaScript off).
4. **vercel.json and server.js had drifted** (CORP missing on CDN files). Fixed by the single definition plus a parity test.
5. **KaTeX does not need `'unsafe-inline'`.** This corrects register entry SEC-14.
6. **The `preload` token on a subdomain has no effect on its own** (§6).
7. **Test tooling only:** the Python browser suite needed the Playwright version matched to the pre-installed Chromium. No application impact.

## 10. Tests performed and their results

All tests ran locally against the real server and a local test database, with seeded throw-away accounts.

| Test | What it covers | Result |
|---|---|---|
| **Baseline**: strict policy forced onto the *old* front end (`SWEEP_FORCE_POLICY=1` in the sweep below) | How much would break | **993 violations**, 16 distinct, all `style-src-attr` (inline `style=""`). No COEP, CORS or static-file failures. |
| **`tests/e2e/headers-sweep.e2e.js`** (headless Chromium, real server, real headers) | Per role, every page (desktop and phone):<br>• **Owner/admin:** all 18 admin pages, with the add-user and import dialogs and the notification bell<br>• **Teacher:** all 17 teacher pages, including exam editor, preview, results, attempt review, question bank, classes, grading, analytics and insights, with the bank dialog and remove-member confirm. Also on a Pixel 7.<br>• **Student:** all 9 student pages, including a released result with KaTeX maths and a **live exam in progress**. Desktop and iPhone 13.<br>• **Signed out:** the welcome and login pages.<br>Recorded throughout: every CSP violation, console error, page error, failed request and failed static file. | **0 violations, 0 problems.** The real response CSP equals the module, COEP is `require-corp`, `crossOriginIsolated === true`, KaTeX renders (≥ 3 formulas), the CSV export downloads (blob link), and with JavaScript off the `<noscript>` message is styled by `/noscript.css` with no errors. |
| **Visual regression** (same sweep, full-page screenshots of all 62 views, old code vs new code) | The design is preserved | Pixel-identical on 46/62. The 16 that differ also differ between **two runs of the old code**. Each was inspected: only clock times (4:26 vs 4:30 PM), random receipt codes, latency (7 ms vs 6 ms) and memory figures. No layout, colour or size change, including the donut legend, meters and score bars that moved to `data-*`. |
| `tests/security-headers.test.js` (new, 5 tests) | Strictness (no `unsafe-*`, wildcard, scheme or `blob:` source; every directive pinned), HSTS format, `vercel.json` parity, headers really sent on `/`, `/index.html`, JS, CSS, `noscript.css`, KaTeX CSS, `/api/health` and `/api/auth/me`, HSTS only in production, all assets same-origin | **5/5 pass** |
| `npm test` (whole back-end and static suite, 263 tests) | Authentication, sessions, RBAC, APIs, DB/RLS, exams, grading, imports, plus the updated CSP assertions | **263/263 pass**. The first run had **1 failure**, caused by this change: `eagle-loader.test.js` grepped `index.html` for the old inline noscript rule. The test now checks `/noscript.css`, and the behaviour is also proven in the browser (above). Re-run: 263/263. |
| `npm run test:e2e` (22 browser tests) | Login and logout, idle sign-out, the exam player (network loss, refresh, two tabs, timer, deadline auto-submit), keyboard-only use, a 360 px phone, results, notifications, access codes, blueprint editor, CSV import, admin oversight, phone drawer, setup/owner/support flow, plus the sweep | **22/22 pass**, all running under the new headers |
| `npm run check` | Parse, CSP-safety (now including styles), SRI guard, migrations, secret scan | **Pass**. Each new rule was also shown to **fail** on a planted violation. |
| Eagle-loader browser suite (26 checks, stub API), run on this branch **and** on unchanged `origin/main` | The loading screen under the real policy | **Same results on both**: 14 pass and 12 fail on `origin/main`, 13 pass and 13 fail on this branch. The 12 shared failures were already there before this change: the stub API predates the v4 front end (404s on newer endpoints, old page titles), and frame-pacing fails in software-rendered Chromium. The one extra failure on this branch is test 1, a layout shift of 0.0578. Re-run 4× on each codebase, it hit **both** (base 2/4, branch 1/4) with the identical value, so it's a timing flake, not a regression. **The stub suite needs updating to v4** (outside this task). |
| `npm audit` | Dependencies | **0 vulnerabilities** |
| Live, read-only | HTTP → HTTPS redirect and current headers of the portal host | `308` → HTTPS. Current HSTS is `max-age=31536000; includeSubDomains`. |

**Not tested (PENDING):**
- Firefox and Safari; only Chromium is automated.
- The deployed site with the new headers; nothing is deployed.
- Mozilla Observatory, securityheaders.com, SSL Labs, OWASP ZAP.
- The apex and `www` domains.

**External integrations:** none run in the browser. Database (Supabase Postgres), email and OTP are server-side, so browser security headers don't affect them, and their test suites pass (above).

## 11. Remaining security risks

| Risk | Rating | Note |
|---|---|---|
| Live headers not yet verified after deploy | — | **PENDING**: Vercel can add or override headers. Check with the commands in §12 and the deployment checklist. |
| Apex and other subdomains not verified for HTTPS / HSTS | Low | **PENDING** (§6) |
| `img-src data:` | Low | Images can't execute. Kept for the SVG icon and upload previews. |
| `style-src 'self'` trusts any same-origin stylesheet | Low | Uploaded images are served with their image type and `nosniff`, so a browser refuses to use them as a stylesheet. Keep uploads image-only. |
| Firefox and Safari not exercised | Low | Only Chromium was automated. All directives used are supported by current Firefox and Safari (COEP `require-corp`: Safari 15.2+, Firefox 79+). Do a manual pass on an iPhone after deploy. |
| No CSP violation reporting | Info | Violations in real browsers are invisible to you. See §12. |
| External scanners not run | Info | **PENDING** (needs deploy and approval) |

## 12. Recommendations for further hardening

| Recommendation | Status |
|---|---|
| Deploy the branch at a time with no exam running, then verify the real headers on `/` and on a CDN file (commands below) | **PENDING** (owner approval) |
| Run Mozilla Observatory, securityheaders.com and SSL Labs (passive) against the deployed portal | **PENDING** (after deploy) |
| Run OWASP ZAP **active** scans only against a staging deployment with test data (a Vercel preview deployment + a separate Supabase project), never production | **PENDING** |
| Verify apex/`www`/all-subdomain HTTPS, then decide on preload submission (§6) | **PENDING** (owner decision) |
| Add a CSP report endpoint (`report-to`) on the portal's own API, rate-limited, logging only directive + source file, to see violations from real browsers | **PENDING** (optional) |
| Trusted Types (`require-trusted-types-for 'script'`): the front end renders with `innerHTML` + `esc()`; a Trusted Types policy would make a missed escape a hard error | **PENDING** (larger change; needs its own review) |
| Keep `npm run check` and `tests/e2e/headers-sweep.e2e.js` in CI so the policy can't silently regress | **IMPLEMENTED** (local); CI wiring **PENDING** |

Post-deploy header check (read-only):
```bash
curl -sI https://exam-portal.buildwitheagle.com.et/
```
```bash
curl -sI https://exam-portal.buildwitheagle.com.et/style.css
```
Both must show the §4 "After" values. In the browser console, `crossOriginIsolated` must answer `true`, with no red CSP or COEP messages.
