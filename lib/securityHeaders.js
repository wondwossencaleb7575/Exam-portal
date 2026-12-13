'use strict';
// The ONE definition of the site's security headers. server.js sends them on every response; vercel.json must carry the same
// values for the static files Vercel serves itself (tests/security-headers.test.js fails if the two ever differ).
// Rationale for each value: docs/security/HEADERS_HARDENING_REPORT.md.

// Content-Security-Policy. Everything the portal uses is served from its own origin; nothing third-party is allowed.
//   default-src 'none'        anything not listed below is refused (workers, media, frames, manifests, prefetch...)
//   script-src 'self'         our own files only: no inline script, no eval, no CDN
//   style-src 'self'          our own stylesheets only: NO inline <style>, NO style="" attributes, NO data: stylesheets.
//                             Dynamic sizes and colours are set through the CSSOM (element.style.x = ...) from typed data attributes
//                             (public/core.js applyStyleData), which CSP permits and which cannot carry arbitrary CSS.
//   img-src 'self' data:      own images and uploaded question images (same origin); data: for one inline SVG icon in style.css
//   font-src 'self'           KaTeX fonts, served from /katex/fonts
//   connect-src 'self'        the portal's own API only
//   object-src/frame-src 'none', frame-ancestors 'none'   no plugins, no frames in or out
//   base-uri 'none'           no <base> tag can redirect relative URLs
//   form-action 'self'        forms can only submit to the portal
const CSP_DIRECTIVES = [
  ["default-src", "'none'"],
  ['script-src', "'self'"],
  ['style-src', "'self'"],
  ['img-src', "'self' data:"],
  ['font-src', "'self'"],
  ['connect-src', "'self'"],
  ['object-src', "'none'"],
  ['frame-src', "'none'"],
  ['frame-ancestors', "'none'"],
  ['base-uri', "'none'"],
  ['form-action', "'self'"]
];
const CSP = CSP_DIRECTIVES.map(([k, v]) => `${k} ${v}`).join('; ');

// Sent on every response (pages, static files, API).
const HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  // Scanner hygiene (OpenVAS 2026-12-09): no Flash/PDF cross-domain policy files may apply to this site, and the legacy XSS auditor
  // stays off ('0' is OWASP's recommendation: the old filter could itself be abused; the CSP above is the real XSS control).
  'X-Permitted-Cross-Domain-Policies': 'none',
  'X-XSS-Protection': '0'
};
// HTTPS only (production): two years would also be accepted; one year meets the preload minimum. See the report before submitting
// anything to hstspreload.org: the preload list works on the registrable domain, not on this subdomain.
const HSTS = 'max-age=31536000; includeSubDomains; preload';

module.exports = { CSP, CSP_DIRECTIVES, HEADERS, HSTS };
