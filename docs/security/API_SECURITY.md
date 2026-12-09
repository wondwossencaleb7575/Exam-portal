# API Security

All endpoints live under `/api` in one Express app (`server.js`). The middleware runs in this order:

| Order | Layer | Behaviour |
|---|---|---|
| 1 | Request id + structured access log | Every response carries `X-Request-Id`. Logs hold the method, path (without query string), status and duration. No bodies, cookies or tokens. |
| 2 | Compression | gzip above 1 KB. |
| 3 | Security headers | One definition in `lib/securityHeaders.js`: CSP `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `Permissions-Policy`, COOP `same-origin`, CORP `same-origin`, COEP `require-corp`, and in production HSTS `max-age=31536000; includeSubDomains; preload`. Static files on Vercel get the same set from `vercel.json`; `tests/security-headers.test.js` fails if the two differ. See `HEADERS_HARDENING_REPORT.md`. |
| 4 | Body parsing | JSON only. 1 MB limit (4 MB for `/api/images`). Oversized → `413 {"error":"That request is too large."}`. Malformed → `400 {"error":"Invalid request."}`. |
| 5 | CSRF | Every non-GET/HEAD/OPTIONS request must carry `X-Requested-With: eagle`. Browsers cannot add that header cross-site without a CORS preflight, and **no CORS is enabled**. If an `Origin` header is present, its host must equal `Host`; `null` or unparsable origins are refused with a clean 403 (SEC-05). Cookies are `SameSite=Strict` as well. API responses are `Cache-Control: no-store`. |
| 6 | Rate limit (courtesy brake) | 120 requests per minute per IP. A cookie gets its own 900-per-minute bucket **only once this process has seen it belong to a real, active session** (SEC-02), so made-up cookies count against the IP. A class behind one school address is not throttled once signed in (tested). The counters are per server instance (SEC-03). The limits that matter for security (sign-in, email codes, setup token, exam access codes) are in the database. |
| 7 | Readiness | 503 with a plain message until the database check passes. A failed check is retried. |
| 8 | Routers | `requireAuth({roles})` + `requirePerm` + ownership in SQL. See [ROLE_PERMISSION_MATRIX.md](ROLE_PERMISSION_MATRIX.md). Someone else's record answers **404**, never 403, so ids cannot be probed. |
| 9 | Errors | `HttpError` → its status and message. Database faults → a friendly message. Anything else → `500 {"error":"Something went wrong…","error_id":"<request id>"}`. The stack trace stays in the server log. Tests assert that no SQL, paths, stack traces or connection details appear in error bodies. |

## Input handling
- **SQL:** parameters only (`?` → `$n`). The only interpolations are placeholder lists, fixed fragments and allowlisted maps (sort orders, columns). `tests/security-input.test.js` fails if a SQL template in `lib/` or `routes/` ever interpolates request data.
- **Ids:** `idOf()` accepts positive safe integers only.
- **Bodies:** every route picks the fields it accepts, so there is no mass assignment. For example, `role`, `is_owner`, `pw_hash` and `must_change` sent to user endpoints are ignored (tested).
- **CSV import:** RFC 4180 parser, size, row and column caps, preview then commit with a digest. **CSV export:** cells starting with `= + - @ TAB CR` are prefixed with `'` (formula injection).
- **Images:** a base64 data URL whose bytes must sniff as JPEG, PNG, GIF or WebP; no SVG; at most 2 MB. Served with the stored MIME type and `nosniff`, only to the owner or to students with an attempt on an exam that uses the image.
- **Text** (names, stems, announcements) is stored as typed and returned as JSON. Escaping happens at render time with `esc()` in `public/core.js`. A static test flags any new unescaped text interpolation in the front end.

## Public endpoints (no sign-in)
| Endpoint | Returns |
|---|---|
| `GET /api/health` | `{"ok":true}` or 503 `{"ok":false}`. **Version and migration level moved to the admin-only `/api/admin/health`** (SEC-10). |
| `GET /api/settings` | School branding (name, colours, time zone, grading scale, contact email). No secrets. |
| `GET /api/setup/status` | Whether setup is needed (no account details). |
| `POST /api/setup/owner` | Only while no owner exists, and only with `SETUP_TOKEN`. |
| `POST /api/auth/login`, `/api/auth/otp/*`, `/api/auth/code/request`, `GET /api/auth/me` | Sign-in flow. `/me` answers `{user:null}` when signed out. |

## Not in scope / not verified
- Edge protection (Vercel Firewall / WAF rules) is not configured in this repository. **NOT VERIFIED** in the production project.
- TLS termination and certificates are handled by Vercel. **NOT VERIFIED.**
