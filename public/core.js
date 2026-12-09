/* Eagle Labs Exam Portal: core client (helpers, design-system components, app shell, router, auth, welcome) */
// The eagle loading screen (eagle-loader.js) is optional to this file: if a browser still holds an older index.html (static files are cached for 5 minutes after a deploy) these no-ops keep the app working.
const EagleLoader = window.EagleLoader || { begin() {}, end() {}, cancel() {}, fail() {}, message() {}, isActive: () => false, isFailed: () => false };
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Strict CSP (style-src-attr is blocked): markup never carries style attributes; static looks are classes (style.css, "u-" utilities).
// The few truly dynamic values (meter/bar sizes, chart legend colours) travel as typed data-* attributes and are applied here through the
// CSSOM, which CSP allows. Only these properties, and only a number (clamped to 0–100 %) or a design-token / hex colour, so injected
// markup cannot smuggle arbitrary CSS through this path. A MutationObserver applies them to everything rendered, before it is painted.
const STYLE_DATA = {
  w: (el, v) => { const n = Number(v); if (v !== '' && Number.isFinite(n)) el.style.width = Math.max(0, Math.min(100, n)) + '%'; },
  h: (el, v) => { const n = Number(v); if (v !== '' && Number.isFinite(n)) el.style.height = Math.max(0, Math.min(100, n)) + '%'; },
  bg: (el, v) => { if (/^(var\(--[a-z0-9-]+\)|#[0-9a-f]{3,8})$/i.test(v)) el.style.background = v; }
};
const STYLE_SEL = Object.keys(STYLE_DATA).map(k => `[data-${k}]`).join(',');
function applyStyleData(root) {
  if (!root.querySelectorAll) return;
  for (const el of root.matches(STYLE_SEL) ? [root, ...root.querySelectorAll(STYLE_SEL)] : root.querySelectorAll(STYLE_SEL))
    for (const k in STYLE_DATA) if (el.hasAttribute('data-' + k)) STYLE_DATA[k](el, el.getAttribute('data-' + k));
}
new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) applyStyleData(n); }).observe(document.documentElement, { childList: true, subtree: true });
const state = { user: null, settings: null, dashSeen: {}, bootFailed: false, unread: 0 };
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } }; // display preferences only
// Text size (display preference only, kept in this browser). Steps in px; html font-size follows --fs so every rem-based size scales together.
const SIZES = [14, 16, 18, 20, 22];
const setSize = px => document.documentElement.style.setProperty('--fs', px + 'px');
function bumpSize(d) { const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs')) || 16, i = Math.max(0, Math.min(SIZES.length - 1, SIZES.indexOf(cur) + d)); setSize(SIZES[i]); store.set('eagle.fs', SIZES[i]); announce('Text size ' + SIZES[i] + ' pixels'); }
{ const sv = Number(store.get('eagle.fs')); if (SIZES.includes(sv)) setSize(sv); }
// Theme: light, dark or follow the device ("system", the default). Applied before the first render to avoid a flash.
const THEMES = ['system', 'light', 'dark'];
const applyTheme = t => { if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
const theme = () => THEMES.includes(store.get('eagle.theme')) ? store.get('eagle.theme') : 'system';
const setTheme = t => { store.set('eagle.theme', t); applyTheme(t); };
applyTheme(theme());
// The CSP forbids inline event handlers, so print buttons use data-print and this one delegated listener.
// "Skip to content" must move focus, not the URL hash: the hash is the router's, and #main would be read as an unknown page.
document.addEventListener('click', e => { if (e.target.closest('a.skip')) { e.preventDefault(); const m = document.getElementById('main'); if (m) { m.tabIndex = -1; m.focus(); } } });
document.addEventListener('click', e => { if (e.target.closest('[data-print]')) print(); });
// Dates are shown and typed in the SCHOOL time zone (Settings), never the computer's. See tz.js.
const schoolTz = () => state.settings?.timezone || TZ.DEFAULT_TZ;
const fd = ms => TZ.format(ms, { tz: schoolTz(), locale: state.settings?.locale, calendar: state.settings?.calendar });
const toLocal = ms => ms ? TZ.toZoned(ms, schoolTz()) : '';
const fromLocal = s => s ? TZ.fromZoned(s, schoolTz()) : null;
const badge = (t, label) => `<span class="badge ${esc(t)}">${esc(label || String(t).replace(/_/g, ' '))}</span>`;
const num = x => x == null ? '–' : (Math.round(x * 100) / 100);
const pctTxt = x => x == null ? '–' : `${Math.round(x * 10) / 10}%`;
// "3 minutes ago" in plain words (relative to now; exact time on hover via title).
function ago(ms) {
  if (!ms) return ''; const s = Math.round((Date.now() - ms) / 1000), a = Math.abs(s), f = s >= 0;
  const t = a < 45 ? 'just now' : a < 3600 ? `${Math.round(a / 60)} min` : a < 86400 ? `${Math.round(a / 3600)} h` : a < 30 * 86400 ? `${Math.round(a / 86400)} d` : '';
  return t === 'just now' ? t : t ? (f ? `${t} ago` : `in ${t}`) : fd(ms);
}
const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();

async function api(url, { method, body, background = false } = {}) {
  let r;
  try { r = await fetch(url, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eagle', ...(background ? { 'X-Eagle-Background': '1' } : {}) }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin', cache: 'no-store' }); } // no-store: the server already forbids caching API responses; this also stops a retry queuing behind an earlier request for the same URL that is still hung
  catch { throw Object.assign(new Error('Cannot reach the server. Check your internet connection.'), { network: true }); }
  const ct = r.headers.get('content-type') || '', j = ct.includes('json') ? await r.json().catch(() => ({})) : {};
  if (!r.ok) {
    if (r.status === 401 && !url.includes('/auth/login') && !url.includes('/auth/otp/')) {
      // Expired or ended sign-in. In the middle of an exam say so plainly: nothing typed is lost (it is kept on this device and the server clock kept running).
      if (j.code === 'idle_timeout' || j.code === 'reauth') state.notice = j.error; // signed out for inactivity / safety: say why on the sign-in page
      else if (/^#\/s\/attempt\//.test(location.hash)) state.notice = 'Your sign-in ended during the exam. Sign in again to carry on. The exam clock kept running on the server, and answers typed on this device are kept and sent when you reopen your exam.';
      state.user = null; location.hash = '#/login';
    } // the code screen handles its own 401 so it can explain why
    if (r.status === 403 && j.code === 'must_change') { location.hash = '#/password'; }
    throw Object.assign(new Error(j.error || 'Request failed'), { status: r.status, data: j });
  }
  return j;
}
const get = u => api(u), post = (u, b) => api(u, { method: 'POST', body: b || {} }), put = (u, b) => api(u, { method: 'PUT', body: b }), patch = (u, b) => api(u, { method: 'PATCH', body: b }), del = u => api(u, { method: 'DELETE' });
const qs_ = o => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

/* ---- math (KaTeX only renders; nothing is ever evaluated) ---- */
const MATH = { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }], throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000 };
const math = el => { if (window.renderMathInElement && el) renderMathInElement(el, MATH); };
const TOOLS = [['x²', '$x^{2}$'], ['xⁿ', '$x^{n}$'], ['xₙ', '$x_{n}$'], ['√', '$\\sqrt{x}$'], ['a⁄b', '$\\frac{a}{b}$'], ['π', '$\\pi$'], ['≤', '$\\le$'], ['≥', '$\\ge$'], ['≠', '$\\ne$'], ['×', '$\\times$'], ['÷', '$\\div$'], ['°', '$^{\\circ}$'], ['∞', '$\\infty$'], ['∑', '$\\sum_{i=1}^{n}$'], ['∫', '$\\int_{a}^{b} f(x)\\,dx$'], ['lim', '$\\lim_{x\\to 0}$'], ['sin', '$\\sin\\theta$'], ['matrix', '$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$']];
const mathBar = () => `<div class="tb" role="toolbar" aria-label="Insert mathematical notation">${TOOLS.map((x, i) => `<button type="button" class="sec sm" data-ins="${i}" aria-label="Insert ${esc(x[0])}">${esc(x[0])}</button>`).join('')}</div>`;
// Inserts snippets into the last text field focused inside `root`.
function bindMathBar(root, fire = true) {
  let last = null;
  root.addEventListener('focusin', e => { if (e.target.matches('textarea,input[type=text],input:not([type])')) last = e.target; });
  root.addEventListener('mousedown', e => { if (e.target.closest('[data-ins]')) e.preventDefault(); });
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-ins]'); if (!b || !last || !root.contains(last)) return;
    const sn = TOOLS[b.dataset.ins][1], p = last.selectionStart ?? last.value.length;
    last.value = last.value.slice(0, p) + sn + last.value.slice(last.selectionEnd ?? p); last.focus(); last.selectionStart = last.selectionEnd = p + sn.length;
    if (fire) last.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const mathText = (s, cls = '') => `<span class="${cls}">${esc(s)}</span>`;

/* ---- icons: one consistent stroke set (drawn for Eagle Labs; 24x24 grid, 1.8 stroke) ---- */
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z', exam: 'M8 3h8l4 4v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3m0 0v4h8V3M8 12h8M8 16h5',
  bank: 'M4 5a2 2 0 0 1 2-2h12v15H6a2 2 0 0 0-2 2zm0 15a2 2 0 0 0 2 2h12v-4M9 7h6M9 11h4', users: 'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm13 9v-1a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  user: 'M20 21v-1a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v1M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', classes: 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6M9 11h.01M15 11h.01',
  chart: 'M3 3v18h18M7 15l4-4 3 3 6-6', insight: 'M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V17h5v-1.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3zm-2 18h4',
  bell: 'M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8m4 13a2 2 0 0 0 4 0', settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-2-1.2L14.5 2h-5l-.4 2.6a7.3 7.3 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.3 7.3 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.3 7.3 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4', pulse: 'M3 12h4l3-8 4 16 3-8h4', calendar: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 2v4M16 2v4',
  megaphone: 'M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1zm13-3a5 5 0 0 1 0 8M7 14l1 6h3', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm10 3-4.3-4.3',
  logout: 'M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3', sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z', monitor: 'M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM8 21h8m-4-4v4', menu: 'M4 6h16M4 12h16M4 18h16',
  chevL: 'M15 18l-6-6 6-6', chevR: 'M9 18l6-6-6-6', plus: 'M12 5v14M5 12h14', download: 'M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2', upload: 'M12 21V9m0 0-4 4m4-4 4 4M4 7V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zm0 0v5h5', check: 'M4 12l5 5L20 6', x: 'M18 6 6 18M6 6l12 12', alert: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-13v5l3 2', grade: 'M12 3 2 8l10 5 10-5zm-6 7.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-5.5', key: 'M15 7a4 4 0 1 1-3.5 6l-6.5 6.5H3v-2l1-1h2v-2h2l2.5-2.5A4 4 0 0 1 15 7zm1.5 0h.01',
  text: 'M17 10H3m18-4H3m18 8H3m14 4H3', lock: 'M6 11V8a6 6 0 1 1 12 0v3M5 11h14v10H5zm7 4v2', eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
  layers: 'm12 3 9 5-9 5-9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5', target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-4a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-4a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  trend: 'M3 17l6-6 4 4 8-8m0 0h-5m5 0v5', star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z', flag: 'M5 21V4m0 0h11l-2 4 2 4H5', info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zm0-5v-5m0-3h.01',
  collapse: 'M4 4h16v16H4zM9 4v16m6-11-3 3 3 3', expand: 'M4 4h16v16H4zM9 4v16m3-11 3 3-3 3', database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'
};
const icon = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[n] || ICONS.info}"/></svg>`;

/* ---- UI helpers ---- */
function toast(msg, type = '') { const t = document.createElement('div'); t.className = 'toast ' + type; t.setAttribute('role', type === 'err' ? 'alert' : 'status'); t.innerHTML = icon(type === 'err' ? 'alert' : type === 'info' ? 'info' : 'check', 'sm') + `<span>${esc(msg)}</span>`; $('#toasts').append(t); setTimeout(() => t.remove(), type ? 7000 : 4000); }
const announce = m => { const l = $('#live'); l.textContent = ''; setTimeout(() => l.textContent = m, 50); };
function modal(html, { wide = false, cls = '' } = {}) {
  const d = document.createElement('dialog'); d.className = [wide ? 'wide' : '', cls].join(' ').trim(); d.innerHTML = html; document.body.append(d); d.addEventListener('close', () => d.remove()); d.showModal(); math(d); return d;
}
// Confirmation for consequential actions.
const confirmDlg = (title, msg, { ok = 'Confirm', danger = false, html = false } = {}) => new Promise(res => {
  const d = modal(`<h2>${esc(title)}</h2><div>${html ? msg : `<p class="u-fs-_95rem mu">${esc(msg)}</p>`}</div><div class="dlg-actions"><button id="n" class="sec">Cancel</button><button id="y" class="${danger ? 'dng' : ''}">${esc(ok)}</button></div>`);
  let v = false; $('#y', d).onclick = () => { v = true; d.close(); }; $('#n', d).onclick = () => d.close(); d.addEventListener('close', () => res(v));
});
// Small form dialog. `fields` is HTML; `read(dialog)` returns the body to send; `run(body)` performs the request. Required fields are checked before sending.
const formDlg = (title, fields, run, { ok = 'Save', wide = false } = {}) => new Promise(res => {
  const d = modal(`<h2>${esc(title)}</h2><form id="fm" novalidate>${fields}<div class="alert err" id="fe" role="alert" hidden></div><div class="dlg-actions"><button type="button" class="sec" id="n">Cancel</button><button type="submit">${esc(ok)}</button></div></form>`, { wide });
  $('#n', d).onclick = () => d.close(); d.addEventListener('close', () => res(false));
  $('#fm', d).onsubmit = async e => { e.preventDefault(); if (!validateForm(e.target)) return; const b = $('button[type=submit]', d); b.disabled = true;
    try { await run(Object.fromEntries(new FormData(e.target))); res(true); d.close(); } catch (x) { $('#fe', d).hidden = false; $('#fe', d).textContent = x.message; b.disabled = false; } };
});
// Client-side form validation (the server validates everything again): marks required/invalid fields and explains them in place.
function validateForm(form) {
  let first = null;
  for (const el of $$('input,select,textarea', form)) {
    const old = el.parentElement?.querySelector(`.ferr[data-for="${el.name || el.id}"]`); if (old) old.remove(); el.removeAttribute('aria-invalid');
    if (el.disabled || el.type === 'hidden' || el.checkValidity()) continue;
    el.setAttribute('aria-invalid', 'true'); const m = document.createElement('div'); m.className = 'ferr'; m.dataset.for = el.name || el.id;
    m.textContent = el.validity.valueMissing ? 'This field is required.' : el.validity.typeMismatch ? `Enter a valid ${el.type === 'email' ? 'email address' : 'value'}.` : el.validity.tooShort ? `Use at least ${el.minLength} characters.` : el.validity.rangeUnderflow || el.validity.rangeOverflow ? `Enter a value between ${el.min || '…'} and ${el.max || '…'}.` : el.validity.patternMismatch ? (el.title || 'Check the format.') : el.validationMessage;
    el.insertAdjacentElement('afterend', m); first ||= el;
  }
  if (first) { first.focus(); return false; } return true;
}
const pager = (total, page, size) => { const pages = Math.max(1, Math.ceil(total / size)); return total > size ? `<div class="pager"><span class="mu">Page ${page} of ${pages} · ${total} total</span><button class="sec sm" data-pg="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${icon('chevL', 'sm')} Previous</button><button class="sec sm" data-pg="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next ${icon('chevR', 'sm')}</button></div>` : `<div class="u-mt-10px mu">${total} total</div>`; };
const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
// Design-system building blocks used by every role's pages.
const ph = (title, sub = '', actions = '', eyebrow = '') => `<div class="ph"><div>${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}<h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${actions ? `<div class="gap">${actions}</div>` : ''}</div>`;
const kpi = (label, value, sub = '', ic = '') => `<div class="kpi"><div class="k">${ic ? icon(ic, 'sm') : ''}${esc(label)}</div><div class="v">${value ?? '–'}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
const empty = (ic, title, text = '', action = '') => `<div class="empty">${`<div class="ei">${icon(ic)}</div>`}<h3>${esc(title)}</h3>${text ? `<p>${text}</p>` : ''}${action}</div>`;
const meter = (p, cls = '') => `<div class="meter ${cls}" role="img" aria-label="${p == null ? 'no data' : Math.round(p) + ' percent'}"><i data-w="${Math.max(0, Math.min(100, p || 0))}"></i></div>`;
const tone = (p, pass = 50) => p == null ? '' : p >= Math.max(pass, 75) ? 'ok' : p >= pass ? '' : p >= pass - 15 ? 'warn' : 'bad';
const hbars = (items, { max = 100, suffix = '%', pass = null } = {}) => items.length ? items.map(i => `<div class="hbar"><span class="l" title="${esc(i.label)}">${esc(i.label)}</span>${meter(i.value / max * 100, pass != null ? tone(i.value, pass) : '')}<span class="v">${i.value == null ? '–' : num(i.value) + suffix}</span></div>`).join('') : '<p class="mu">No data yet.</p>';
// SVG charts: drawn from real numbers only; a chart with no data says so instead of drawing an empty frame.
function lineChart(points, { max = 100, height = 180, ref = null, suffix = '%', width = 640 } = {}) {
  const P = points.filter(p => p.value != null); if (!P.length) return '<p class="mu">Not enough data for a chart yet.</p>';
  const W = width, H = height, L = 34, B = 26, T = 10, R = 10, x = i => L + (P.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (P.length - 1)), y = v => T + (1 - v / max) * (H - T - B);
  const ticks = [0, .25, .5, .75, 1].map(f => f * max), path = P.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const every = Math.ceil(P.length / 8);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Line chart: ${P.map(p => `${esc(p.label)} ${num(p.value)}${suffix}`).join(', ')}">
    ${ticks.map(t => `<line class="grid-l" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${num(t)}</text>`).join('')}
    ${ref != null ? `<line class="ref" x1="${L}" x2="${W - R}" y1="${y(ref)}" y2="${y(ref)}"><title>Pass mark ${ref}%</title></line>` : ''}
    <path class="ar" d="${path} L${x(P.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z"/><path class="ln" d="${path}"/>
    ${P.map((p, i) => `<circle class="pt" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5"><title>${esc(p.label)}: ${num(p.value)}${suffix}</title></circle>${i % every === 0 || i === P.length - 1 ? `<text class="ax" x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="${P.length > 1 && i === 0 ? 'start' : P.length > 1 && i === P.length - 1 ? 'end' : 'middle'}">${esc(String(p.short ?? p.label).slice(0, 16))}</text>` : ''}`).join('')}</svg>`;
}
function barChart(items, { max = null, height = 180, suffix = '' } = {}) {
  if (!items.length || items.every(i => !i.value)) return '<p class="mu">No data yet.</p>';
  const W = 640, H = height, L = 30, B = 26, T = 16, R = 6, m = max ?? Math.max(1, ...items.map(i => i.value || 0)), bw = (W - L - R) / items.length, y = v => T + (1 - v / m) * (H - T - B);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart: ${items.map(i => `${esc(i.label)} ${i.value}${suffix}`).join(', ')}">
    ${[0, .5, 1].map(f => `<line class="grid-l" x1="${L}" x2="${W - R}" y1="${y(f * m)}" y2="${y(f * m)}"/><text class="ax" x="${L - 6}" y="${y(f * m) + 4}" text-anchor="end">${num(f * m)}</text>`).join('')}
    ${items.map((i, k) => { const v = i.value || 0, h = Math.max(v ? 2 : 0, y(0) - y(v)); return `<rect class="br" x="${(L + k * bw + bw * .18).toFixed(1)}" y="${(y(0) - h).toFixed(1)}" width="${(bw * .64).toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${esc(i.label)}: ${v}${suffix}</title></rect>${v ? `<text class="vl" x="${(L + k * bw + bw / 2).toFixed(1)}" y="${(y(0) - h - 4).toFixed(1)}" text-anchor="middle">${num(v)}</text>` : ''}<text class="ax" x="${(L + k * bw + bw / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle">${esc(String(i.short ?? i.label).slice(0, 10))}</text>`; }).join('')}</svg>`;
}
function donut(parts, { size = 120, label = '' } = {}) {
  const total = parts.reduce((s, p) => s + p.value, 0); if (!total) return '<p class="mu">No data yet.</p>';
  const r = 46, c = 2 * Math.PI * r; let off = 0;
  return `<div class="donut"><svg width="${size}" height="${size}" viewBox="0 0 120 120" role="img" aria-label="${parts.map(p => `${esc(p.label)} ${p.value}`).join(', ')}"><circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="14"/>
    ${parts.filter(p => p.value).map(p => { const l = p.value / total * c, s = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${p.color}" stroke-width="14" stroke-dasharray="${l.toFixed(2)} ${(c - l).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 60 60)"><title>${esc(p.label)}: ${p.value}</title></circle>`; off += l; return s; }).join('')}
    <text x="60" y="58" text-anchor="middle" class="u-font-700-20px-font u-fill-ink">${total}</text><text x="60" y="76" text-anchor="middle" class="u-font-500-10px-font u-fill-text-3">${esc(label)}</text></svg>
    <div class="u-fd-column u-gap-6px legend">${parts.map(p => `<span><i data-bg="${p.color}"></i>${esc(p.label)} <b>${p.value}</b></span>`).join('')}</div></div>`;
}
// Download a server file (CSV/PDF) with the session cookie; shows a toast instead of navigating away on an error.
async function download(url) {
  try {
    const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Requested-With': 'eagle' } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'Download failed.'); }
    const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || 'download', blob = await r.blob(), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  } catch (e) { toast(e.message, 'err'); }
}
document.addEventListener('click', e => { const b = e.target.closest('[data-download]'); if (b) { e.preventDefault(); download(b.dataset.download); } });

/* ---- layout + router ---- */
let cleanup = null; // set by views that own timers/listeners
function render(html, { title = 'Eagle Labs Exam Portal', home = false, keepLoader = false } = {}) {
  if (cleanup) { cleanup(); cleanup = null; }
  closePops();
  document.body.classList.toggle('home', home); document.title = title + ' · ' + (state.settings?.short_name || state.settings?.school_name || 'Eagle Labs'); $('#root').innerHTML = html; math($('#root')); scrollTo(0, 0);
  const h = $('#main h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  if (!keepLoader) EagleLoader.end(); // the page is really rendered: let the eagle screen fade out over it (loading() and views that still await data pass keepLoader)
}
// Navigation per role. [hash, label, icon, section]. The first entry is the role's home.
const NAV = {
  admin: [['#/a', 'Overview', 'home', 'Platform'], ['#/a/exams', 'Exams', 'exam', 'Platform'], ['#/a/users', 'Users', 'users', 'People'], ['#/a/students', 'Students', 'grade', 'People'], ['#/a/classes', 'Classes', 'classes', 'Academics'], ['#/a/academics', 'Years & subjects', 'calendar', 'Academics'],
    ['#/announcements', 'Announcements', 'megaphone', 'Communication'], ['#/a/audit', 'Audit log', 'shield', 'System'], ['#/a/support', 'Support access', 'key', 'System'], ['#/a/settings', 'Settings', 'settings', 'System'], ['#/a/system', 'System health', 'pulse', 'System']],
  teacher: [['#/t', 'Dashboard', 'home', 'Workspace'], ['#/t/exams', 'Exams', 'exam', 'Workspace'], ['#/t/bank', 'Question bank', 'bank', 'Workspace'], ['#/t/grading', 'Grading', 'check', 'Workspace'],
    ['#/t/classes', 'Classes', 'classes', 'People'], ['#/t/students', 'Students', 'users', 'People'], ['#/t/insights', 'Question insights', 'insight', 'Analytics'], ['#/t/analytics', 'Analytics', 'chart', 'Analytics'], ['#/announcements', 'Announcements', 'megaphone', 'Analytics']],
  student: [['#/s', 'Dashboard', 'home', ''], ['#/s/results', 'Results', 'grade', ''], ['#/s/performance', 'Performance', 'trend', ''], ['#/announcements', 'Announcements', 'megaphone', '']]
};
const ROLE_LABEL = { admin: 'Administrator', teacher: 'Teacher', student: 'Student', support: 'Support (read-only)' };
// Support accounts get a read-only subset of the administrator pages; which ones depends on the scope the school granted (the SERVER enforces it).
const SUPPORT_NAV = { technical: [['#/a/system', 'System health', 'pulse', 'Support'], ['#/a/exams', 'Exams', 'exam', 'Support'], ['#/a/academics', 'Years & subjects', 'calendar', 'Support'], ['#/a/settings', 'Settings', 'settings', 'Support']],
  read: [['#/a', 'Overview', 'home', 'Support'], ['#/a/system', 'System health', 'pulse', 'Support'], ['#/a/exams', 'Exams', 'exam', 'Support'], ['#/a/users', 'Users', 'users', 'Support'], ['#/a/academics', 'Years & subjects', 'calendar', 'Support'], ['#/a/audit', 'Audit log', 'shield', 'Support'], ['#/a/settings', 'Settings', 'settings', 'Support']] };
const navFor = u => u.role === 'support' ? (SUPPORT_NAV[u.support_scope] || SUPPORT_NAV.technical) : NAV[u.role] || [];
// May a support account open this administrator page? (Only screens of its scope; detail pages of exams/users only with the "read" scope.)
const supportMay = (u, path) => navFor(u).some(([h]) => path === h.slice(1)) || (u.support_scope === 'read' && /^\/a\/(exams|users)\/\d+$/.test(path));
const activeNav = (u, here) => navFor(u).filter(([h]) => here === h || (h.length > 4 && here.startsWith(h + '/')) || (h.length > 4 && here.startsWith(h + '?'))).sort((a, b) => b[0].length - a[0].length)[0];
function shell(u, inner, { narrow, crumbs }) {
  const here = location.hash, cur = activeNav(u, here), set = state.settings || {};
  let sec = null; const items = navFor(u).map(([h, l, ic, s]) => { const head = s && s !== sec ? `<div class="sb-sec">${esc(s)}</div>` : ''; sec = s; return `${head}<a href="${h}" ${cur && cur[0] === h ? 'aria-current="page"' : ''} title="${esc(l)}">${icon(ic)}<span>${esc(l)}</span>${h === '#/t/grading' && state.pendingGrades ? `<span class="cnt">${state.pendingGrades}</span>` : ''}</a>`; }).join('');
  const cr = crumbs || [cur ? [cur[1], cur[0]] : null].filter(Boolean);
  const crumbHtml = `<nav class="crumbs" aria-label="Breadcrumb"><a href="${navFor(u)[0][0]}">${esc(set.short_name || 'Home')}</a>${cr.map(([l, h], i) => `<span class="sep" aria-hidden="true">/</span>${h && i < cr.length - 1 ? `<a href="${h}">${esc(l)}</a>` : `<span aria-current="page">${esc(l)}</span>`}`).join('')}</nav>`;
  return `<div class="app ${store.get('eagle.sb') === '1' ? 'collapsed' : ''}" id="app"><div class="scrim" id="scrim"></div>
    <aside class="sb" aria-label="Main navigation"><a class="sb-brand" href="${navFor(u)[0][0]}"><img src="/img/emblem.png" alt="" width="30" height="30"><span><b>${esc(set.product_name || 'Eagle Labs Exam Portal')}</b><small>${esc(set.school_name || '')}</small></span></a>
      <nav class="sb-nav" aria-label="Main">${items}</nav>
      <div class="sb-foot"><button class="iconbtn" id="collapse" title="Collapse sidebar" aria-label="Collapse sidebar">${icon(store.get('eagle.sb') === '1' ? 'expand' : 'collapse')}</button><span class="ver">${esc(ROLE_LABEL[u.role])} workspace</span></div></aside>
    <div class="col"><header class="topbar"><button class="iconbtn" id="menubtn" aria-label="Open menu">${icon('menu')}</button>${crumbHtml}
      <div class="tb-actions"><button class="searchbtn" id="srch" aria-label="Search (Ctrl+K)">${icon('search', 'sm')}<span>Search…</span><kbd>Ctrl K</kbd></button>
      <button class="iconbtn" id="bell" aria-label="Notifications" aria-haspopup="true" aria-expanded="false">${icon('bell')}<span class="dot" id="bell-dot" ${state.unread ? '' : 'hidden'}>${state.unread > 9 ? '9+' : state.unread}</span></button>
      <button class="profbtn" id="prof" aria-haspopup="true" aria-expanded="false" aria-label="Account menu"><span class="avatar">${esc(initials(u.name))}</span><span class="pn">${esc(u.name)}</span></button></div></header>
      <main id="main" class="${narrow ? 'narrow' : ''}">${u.role === 'support' ? `<div class="alert warn" role="status">${icon('key', 'sm')} <b>Support access, read-only.</b> ${esc(u.support_scope === 'read' ? 'You can view accounts, results and the audit log.' : 'Technical pages only; no student data.')} Ends ${esc(fd(u.support_until))}. Everything you open is recorded in the school's audit log.</div>` : ''}${inner}</main>
      <div class="ft">${esc(set.footer_note || 'Made by Eagle Labs and Tch. Getamesay')}</div></div></div>`;
}
function page(inner, { title, narrow = false, keepLoader = false, crumbs = null } = {}) {
  const u = state.user;
  render(shell(u, inner, { narrow, crumbs }), { title, keepLoader });
  bindShell(u);
}
function bindShell(u) {
  const app = $('#app'); if (!app) return;
  $('#collapse').onclick = () => { const c = !app.classList.contains('collapsed'); app.classList.toggle('collapsed', c); store.set('eagle.sb', c ? '1' : '0'); $('#collapse').innerHTML = icon(c ? 'expand' : 'collapse'); };
  $('#menubtn').onclick = () => app.classList.add('open'); $('#scrim').onclick = () => app.classList.remove('open');
  $$('.sb-nav a', app).forEach(a => a.addEventListener('click', () => app.classList.remove('open')));
  $('#srch').onclick = palette; $('#bell').onclick = e => notifMenu(e.currentTarget); $('#prof').onclick = e => profileMenu(e.currentTarget, u);
}
// ---- popovers (profile + notifications) ----
let popEl = null, popBtn = null;
function closePops() { if (popEl) { popEl.remove(); popEl = null; } if (popBtn) { popBtn.setAttribute('aria-expanded', 'false'); popBtn = null; } }
function openPop(btn, html) {
  const was = popBtn === btn; closePops(); if (was) return null;
  const p = document.createElement('div'); p.className = 'pop'; p.setAttribute('role', 'menu'); p.innerHTML = html; document.body.append(p);
  const r = btn.getBoundingClientRect(), w = p.offsetWidth; p.style.top = (r.bottom + 6) + 'px'; p.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  popEl = p; popBtn = btn; btn.setAttribute('aria-expanded', 'true'); const f = $('a,button', p); if (f) f.focus(); return p;
}
document.addEventListener('mousedown', e => { if (popEl && !popEl.contains(e.target) && !popBtn?.contains(e.target)) closePops(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && popEl) { const b = popBtn; closePops(); b?.focus(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && state.user && $('#app')) { e.preventDefault(); palette(); }
});
function profileMenu(btn, u) {
  const t = theme(), p = openPop(btn, `<div class="ph2"><div class="u-d-flex u-gap-10px u-ai-center"><span class="avatar">${esc(initials(u.name))}</span><div><b>${esc(u.name)}</b><div class="xs">${esc(u.email)} · ${esc(ROLE_LABEL[u.role])}</div></div></div></div><hr>
    <a class="mi" role="menuitem" href="#/account">${icon('user')}Account &amp; preferences</a><a class="mi" role="menuitem" href="#/password">${icon('lock')}Change password</a><a class="mi" role="menuitem" href="#/notifications">${icon('bell')}All notifications</a><hr>
    <div class="ph2"><span class="xs">Theme</span><div class="seg" role="group" aria-label="Theme">${THEMES.map(x => `<button type="button" data-th="${x}" aria-pressed="${t === x}" title="${x}">${icon(x === 'system' ? 'monitor' : x === 'light' ? 'sun' : 'moon', 'sm')}</button>`).join('')}</div></div>
    <div class="ph2"><span class="xs">Text size</span><div class="seg" role="group" aria-label="Text size"><button type="button" id="tsm" aria-label="Smaller text">A−</button><button type="button" id="tsp" aria-label="Larger text">A+</button></div></div><hr>
    <button class="mi danger" role="menuitem" id="lo">${icon('logout')}Sign out</button>`);
  if (!p) return;
  $$('[data-th]', p).forEach(b => b.onclick = () => { setTheme(b.dataset.th); $$('[data-th]', p).forEach(x => x.setAttribute('aria-pressed', x === b)); });
  $('#tsm', p).onclick = () => bumpSize(-1); $('#tsp', p).onclick = () => bumpSize(1);
  $$('a.mi', p).forEach(a => a.addEventListener('click', closePops));
  $('#lo', p).onclick = async () => { closePops(); await post('/api/auth/logout').catch(() => {}); state.user = null; state.dashSeen = {}; state.unread = 0; location.hash = '#/'; };
}
const NKIND = { exam_published: ['exam', 'accent'], exam_upcoming: ['clock', 'warn'], exam_cancelled: ['x', 'bad'], result_released: ['grade', 'ok'], announcement: ['megaphone', 'accent'], grading: ['check', ''], system: ['info', ''] };
const notifItem = n => { const [ic, c] = NKIND[n.kind] || ['info', '']; return `<a class="notif ${n.read_at ? '' : 'unread'}" href="${esc(n.link || '#/notifications')}" data-nid="${n.id}"><span class="ic ${c}">${icon(ic, 'sm')}</span><span class="u-minw-0"><div class="t">${esc(n.title)}</div>${n.body ? `<div class="d">${esc(n.body)}</div>` : ''}<div class="w" title="${esc(fd(n.created))}">${esc(ago(n.created))}</div></span></a>`; };
async function notifMenu(btn) {
  const p = openPop(btn, `<div class="ph2"><b>Notifications</b><button class="ghost sm" id="nra">Mark all read</button></div><div class="notif-list" id="nl"><div class="sk t"></div><div class="sk t"></div><div class="sk t"></div></div><hr><a class="mi" href="#/notifications">${icon('bell')}View all</a>`);
  if (!p) return; p.style.width = 'min(380px,94vw)';
  try {
    const r = await get('/api/notifications?size=8'); setUnread(r.unread); if (!$('#nl', p)) return;
    $('#nl', p).innerHTML = r.items.length ? r.items.map(notifItem).join('') : empty('bell', 'You are all caught up', 'New exams, results and announcements will appear here.');
    $$('[data-nid]', p).forEach(a => a.addEventListener('click', () => { post(`/api/notifications/${a.dataset.nid}/read`).catch(() => {}); closePops(); }));
    $('#nra', p).onclick = async () => { await post('/api/notifications/read-all'); setUnread(0); $$('.notif.unread', p).forEach(x => x.classList.remove('unread')); };
    $$('a.mi', p).forEach(a => a.addEventListener('click', closePops));
  } catch (e) { if ($('#nl', p)) $('#nl', p).innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}
function setUnread(n) { state.unread = n; const d = $('#bell-dot'); if (d) { d.hidden = !n; d.textContent = n > 9 ? '9+' : n; } }
// Poll the unread count gently (once a minute, only while the tab is visible and the app shell is shown: never during an exam).
setInterval(() => { if (state.user && !document.hidden && $('#app')) api('/api/notifications/count', { background: true }).then(r => setUnread(r.unread)).catch(() => {}); }, 60000);
// ---- command palette: pages + server search (role-scoped by the server) ----
function palette() {
  if ($('dialog.palette')) return; closePops();
  const pages = navFor(state.user).map(([h, l, ic]) => ({ link: h, title: l, ic, sub: 'Page' })).concat([{ link: '#/account', title: 'Account & preferences', ic: 'user', sub: 'Page' }, { link: '#/notifications', title: 'Notifications', ic: 'bell', sub: 'Page' }]);
  const d = modal(`<div class="pin">${icon('search')}<input id="pq" placeholder="Search pages${state.user.role === 'student' ? ' and exams' : ', exams, people, questions'}…" autocomplete="off" aria-label="Search"><kbd>Esc</kbd></div><div class="pres" id="pr" role="listbox"></div><div class="pfoot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span></div>`, { cls: 'palette' });
  const TI = { user: 'user', exam: 'exam', class: 'classes', question: 'bank', student: 'grade' }; let sel = 0, items = [];
  const draw = (remote = []) => {
    const q = $('#pq', d).value.trim().toLowerCase(), pg = pages.filter(p => !q || p.title.toLowerCase().includes(q));
    items = [...pg, ...remote.map(r => ({ ...r, ic: TI[r.type] || 'file' }))]; sel = Math.min(sel, Math.max(0, items.length - 1));
    $('#pr', d).innerHTML = (pg.length ? `<div class="pg-h">Pages</div>` : '') + pg.map((p, i) => `<a class="pi" role="option" href="${p.link}" aria-selected="${i === sel}">${icon(p.ic, 'sm')}${esc(p.title)}</a>`).join('')
      + (remote.length ? `<div class="pg-h">Results</div>` + remote.map((r, k) => `<a class="pi" role="option" href="${esc(r.link)}" aria-selected="${pg.length + k === sel}">${icon(TI[r.type] || 'file', 'sm')}<span>${esc(r.title)}</span><small>${esc(r.sub || r.type)}</small></a>`).join('') : '')
      + (!items.length ? `<div class="u-p-22px empty">${esc(q.length < 2 ? 'Type at least 2 characters.' : 'Nothing found.')}</div>` : '');
    $$('.pi', d).forEach(a => a.addEventListener('click', () => d.close()));
  };
  let seq = 0; const remote = debounce(async () => { const q = $('#pq', d).value.trim(), my = ++seq; if (q.length < 2) return draw(); try { const r = await get('/api/search?q=' + encodeURIComponent(q)); if (my === seq && d.open) draw(r.items); } catch { draw(); } }, 220);
  $('#pq', d).oninput = () => { sel = 0; draw(); remote(); };
  $('#pq', d).onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length); $$('.pi', d).forEach((a, i) => a.setAttribute('aria-selected', i === sel)); $$('.pi', d)[sel]?.scrollIntoView({ block: 'nearest' }); }
    if (e.key === 'Enter' && items[sel]) { e.preventDefault(); location.hash = items[sel].link; d.close(); }
  };
  draw(); $('#pq', d).focus();
}
// Which views get the full eagle screen: a user's FIRST dashboard load of the session, and opening/resuming an exam. Every other load keeps the small spinner.
const FULL_LOAD = [[/^#\/s$/, 'dashboard'], [/^#\/t$/, 'dashboard'], [/^#\/a(\/users)?$/, 'dashboard'], [/^#\/s\/attempt\/\d+$/, 'exam']];
const skeleton = () => `<div class="sk h"></div><div class="g4">${'<div class="kpi"><div class="u-w-50pct sk t"></div><div class="u-h-26px u-w-70pct sk t"></div></div>'.repeat(4)}</div><div class="card"><div class="sk t"></div><div class="u-w-80pct sk t"></div><div class="u-w-60pct sk t"></div><div class="u-mt-14px sk b"></div></div>`;
function loading() {
  const hit = FULL_LOAD.find(([re]) => re.test(location.hash)), kind = hit && hit[1], role = state.user && state.user.role;
  if (kind === 'exam') EagleLoader.begin({ context: 'exam', delay: 150, retry: route });
  else if (kind === 'dashboard' && role && !state.dashSeen[role]) { state.dashSeen[role] = true; EagleLoader.begin({ context: 'dashboard', delay: 150, retry: route }); }
  else if (EagleLoader.isActive()) EagleLoader.begin({ context: kind || undefined, retry: route }); // start-up / sign-in screen is already up: keep it, relabel it
  // Skeleton inside the app shell (signed-in pages), or a small spinner (exam player, sign-in).
  if (state.user && kind !== 'exam') { render(shell(state.user, `<div aria-busy="true" aria-label="Loading">${skeleton()}</div>`, {}), { keepLoader: true }); bindShell(state.user); }
  else render('<main id="main"><p><span class="spin"></span> Loading…</p></main>', { keepLoader: true });
}
const errorPage = (e, retry) => { if (EagleLoader.isActive()) return EagleLoader.fail({ message: e.message, retry }); const m = `<div class="card">${empty('alert', e.status === 404 ? 'Not found' : 'Something went wrong', esc(e.message), '<button class="sec" id="rt">Try again</button>')}</div>`; if (state.user) page(m, { title: 'Error' }); else render(`<main id="main"><h1>Something went wrong</h1>${m}</main>`); $('#rt').onclick = retry; };
// Error boundary for anything a view forgot to catch: tell the user instead of failing silently.
addEventListener('unhandledrejection', e => { const m = e.reason?.message; if (e.reason?.status === 401) { e.preventDefault(); return; } if (m) toast(m, 'err'); }); // a 401 already sent the person to the sign-in page

const routes = []; const R = (re, fn, roles) => routes.push([re, fn, roles]);
async function route() {
  if (state.bootFailed) return; // start-up failed and the screen is offering Try again; do not paper over it by routing as signed-out
  const hash = location.hash.replace(/^#/, '') || '/', path = hash.split('?')[0];
  if (state.user === null && !['/', '/login'].includes(path)) { try { state.user = await meUser(); } catch { state.user = false; } }
  if (state.user === null) { try { state.user = await meUser(); } catch { state.user = false; } }
  for (const [re, fn, roles] of routes) {
    const m = re.exec(path); if (!m) continue;
    if (roles) { if (!state.user) return (location.hash = '#/login'); if (state.user.must_change && path !== '/password') return (location.hash = '#/password');
      const okRole = roles.includes(state.user.role) || (state.user.role === 'support' && roles.includes('admin') && supportMay(state.user, path));
      if (!okRole) return (location.hash = state.user.role === 'support' ? homeFor(state.user) : '#/'); }
    try { await fn(...m.slice(1)); } catch (e) { if (e.status !== 401) errorPage(e, route); } return;
  }
  location.hash = '#/';
}
const query = () => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
addEventListener('hashchange', route);
// Loads the signed-in user AND the school settings in one request; applies the school's brand colour if it keeps white text readable (WCAG AA, 4.5:1).
async function meUser() {
  const r = await get('/api/auth/me'); state.codeLogin = !!r.code_login; if (r.settings) { state.settings = r.settings; applyBrand(); }
  if (r.user) get('/api/notifications/count').then(x => setUnread(x.unread)).catch(() => {});
  return r.user || false;
}
function applyBrand() {
  const c = state.settings?.brand_color, m = /^#([0-9a-f]{6})$/i.exec(c || ''); if (!m) return;
  const lin = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }, n = parseInt(m[1], 16), L = .2126 * lin(n >> 16) + .7152 * lin((n >> 8) & 255) + .0722 * lin(n & 255);
  if (1.05 / (L + .05) >= 4.5) document.documentElement.style.setProperty('--school', c); // used for the sign-in panel; the app palette stays the design system's
}
// Before the first render the page needs the deferred KaTeX scripts (they run before DOMContentLoaded) and KaTeX's stylesheet (loaded non-blocking as media=print, see index.html).
const domReady = () => document.readyState === 'loading' ? new Promise(r => addEventListener('DOMContentLoaded', r, { once: true })) : Promise.resolve();
const katexCss = () => new Promise(r => {
  const l = document.getElementById('katex-css'); if (!l || l.media === 'all') return r();
  const go = () => { l.media = 'all'; r(); };
  if (l.sheet) return go();                                   // already downloaded
  l.addEventListener('load', go, { once: true }); l.addEventListener('error', r, { once: true }); setTimeout(go, 6000); // never hold the app back for longer than 6 s
});
async function boot() {
  state.bootFailed = false; const dom = Promise.all([domReady(), katexCss()]);
  EagleLoader.begin({ context: 'startup', delay: 0, retry: boot });
  // Signed-out is a normal answer from /me (user: null), so a thrown error here is a genuine failure (offline, server or database down).
  try { state.user = await meUser(); }
  catch (e) { state.bootFailed = true; return EagleLoader.fail({ title: 'We could not reach Eagle Labs Exam Portal', message: e.message || 'Check your internet connection and try again.', retry: boot }); }
  await dom; route();
}
const homeFor = u => u.role === 'teacher' ? '#/t' : u.role === 'admin' ? '#/a' : u.role === 'support' ? '#/a/system' : '#/s';

/* ---- welcome + auth ---- */
const authSide = () => { const s = state.settings || {}; return `<aside class="auth-side"><div class="brand"><img src="/img/emblem.png" alt="" width="42" height="42"><span>${esc(s.product_name || 'Eagle Labs Exam Portal')}</span></div>
  <div><h2>Examinations you can trust, from any device.</h2><ul><li>${icon('clock')}<span>The exam clock runs on the server. Refreshing never adds time, and nothing is lost if the connection drops.</span></li><li>${icon('lock')}<span>Answers are marked on the server. Answer keys never reach a browser.</span></li><li>${icon('eye')}<span>Results appear only when your teacher releases them.</span></li></ul></div>
  <div class="fine">${esc(s.school_name || '')}${s.footer_note ? ' · ' + esc(s.footer_note) : ''}</div></aside>`; };
R(/^\/$/, async () => {
  if (state.user === null) { try { state.user = await meUser(); } catch { state.user = false; } }
  if (state.user && !state.user.must_change) return (location.hash = homeFor(state.user));
  const s = state.settings || {};
  render(`<div class="wc"><header class="wh"><span class="brand"><img src="/img/emblem.png" alt="" width="38" height="38">${esc(s.product_name || 'Eagle Labs Exam Portal')}</span><a class="btn sec sm" href="#/login">Sign in</a></header>
  <div class="wg"><div class="wt"><span class="pill"><b>${esc(s.short_name || 'Portal')}</b>${esc(s.school_name || '')}</span><h1 id="wh">Secure online exams for <em>${esc(s.short_name || s.school_name || 'your school')}</em>.</h1>
  <p class="wl2">Take your exams from any device. Sign in with the account your school gave you, open your assigned exam and start when you are ready.</p>
  <div class="wa"><a class="btn lg" href="#/login">Sign in ${icon('chevR', 'sm')}</a></div>
  <ul class="wk"><li>${icon('check')}<span>The exam timer runs on the server, so refreshing the page never adds time.</span></li><li>${icon('check')}<span>Answers are saved automatically and marked on the server. Answer keys never reach your browser.</span></li><li>${icon('check')}<span>Results appear only when your teacher releases them.</span></li></ul></div>
  <div class="wi"><div class="frame"><img src="/img/exam-illustration.svg" alt=""></div></div></div>
  <footer class="wf"><span>Made by <b>Eagle Labs</b> and <b>Tch. Getamesay</b></span><span>${esc(s.school_name || '')}</span></footer></div>`, { home: true });
});
R(/^\/login$/, async () => {
  if (state.user === null) { try { state.user = await meUser(); } catch { state.user = false; } }
  if (state.user && !state.user.must_change) return (location.hash = homeFor(state.user));
  const setup = await get('/api/setup/status').catch(() => null);
  render(`<div class="auth">${authSide()}<div class="auth-main"><main id="main" class="auth-box"><h1>Sign in</h1><p class="sub">Welcome back. Use the account your school created for you.</p>
    ${setup && setup.state === 'needs_owner' ? `<div class="alert info">${icon('key', 'sm')} This portal has no accounts yet. <a href="#/setup">Complete the one-time setup</a> to create the school's owner account.</div>` : ''}<form class="card" id="f" novalidate>
    <label class="f" for="em">Email</label><input id="em" type="email" autocomplete="username" required>
    <label class="f" for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
    ${state.notice ? `<div class="alert info" role="status">${esc(state.notice)}</div>` : ''}
    <div class="alert err" id="er" role="alert" hidden></div><button type="submit" class="u-mt-16px block lg">Sign in</button>
    <p class="u-mt-14px mu">There is no public sign-up. Your teacher or administrator creates your account. Forgot your password? Ask them for a reset.</p></form>
    ${state.codeLogin ? `<form class="card" id="cf" novalidate><h2>No password? Use an email code</h2><p class="mu">Students can sign in with a 6-digit code sent to the email address on their account. Your first sign-in must use the temporary password from your teacher.</p>
    <label class="f" for="ce">Email</label><input id="ce" type="email" autocomplete="email" required><div class="alert err" id="ce-er" role="alert" hidden></div>
    <button type="submit" class="u-mt-14px sec block">Email me a code</button></form>` : ''}<p class="u-ta-center"><a href="#/">${icon('chevL', 'sm')} Home</a></p></main></div></div>`, { title: 'Sign in' });
  state.notice = null;
  $('#f').onsubmit = async e => { e.preventDefault(); if (!validateForm(e.target)) return; const b = $('button', e.target); b.disabled = true; $('#er').hidden = true;
    EagleLoader.begin({ context: 'auth', delay: 250 });
    try { const r = await post('/api/auth/login', { email: $('#em').value, password: $('#pw').value });
      if (r.otp_required) { state.user = false; state.viaCode = false; location.hash = '#/verify'; return; } // password accepted, but NOT signed in yet: a code was emailed
      state.user = r.user; get('/api/notifications/count').then(x => setUnread(x.unread)).catch(() => {}); location.hash = r.user.must_change ? '#/password' : homeFor(r.user); }
    catch (x) { EagleLoader.cancel(); $('#er').hidden = false; $('#er').textContent = x.message; b.disabled = false; } };
  if ($('#cf')) $('#cf').onsubmit = async e => { e.preventDefault(); if (!validateForm(e.target)) return; const b = $('button', e.target), er = $('#ce-er'); if (b.disabled) return; b.disabled = true; er.hidden = true;
    try { await post('/api/auth/code/request', { email: $('#ce').value }); state.user = false; state.viaCode = true; location.hash = '#/verify'; }  // the answer is the same for every address, so this never says whether an account exists
    catch (x) { er.hidden = false; er.textContent = x.message; b.disabled = false; } };
});
const passwordForm = () => `<form class="card" id="f" novalidate>
    ${state.user.must_change ? '<div class="alert info">You are using a temporary password. Choose your own to continue.</div>' : ''}
    <label class="f" for="c">Current password</label><input id="c" type="password" autocomplete="current-password" required>
    <label class="f" for="n">New password</label><input id="n" type="password" autocomplete="new-password" required minlength="10"><div class="help">At least 10 characters, with letters and a number.</div>
    <label class="f" for="n2">Repeat the new password</label><input id="n2" type="password" autocomplete="new-password" required>
    <div class="alert err" id="er" role="alert" hidden></div><div class="u-mt-16px row l"><button>Save password</button></div></form>`;
function bindPassword() {
  $('#f').onsubmit = async e => { e.preventDefault(); if (!validateForm(e.target)) return; $('#er').hidden = true;
    if ($('#n').value !== $('#n2').value) { $('#er').hidden = false; $('#er').textContent = 'The two new passwords are different.'; return; }
    try { await post('/api/auth/change-password', { current: $('#c').value, next: $('#n').value }); state.user.must_change = false; toast('Password changed'); location.hash = homeFor(state.user); } catch (x) { $('#er').hidden = false; $('#er').textContent = x.message; } };
}
R(/^\/password$/, async () => {
  if (!state.user) return (location.hash = '#/login');
  if (state.user.must_change) render(`<div class="auth">${authSide()}<div class="auth-main"><main id="main" class="auth-box"><h1>Choose a new password</h1><p class="sub">Signed in as ${esc(state.user.email)}.</p>${passwordForm()}</main></div></div>`, { title: 'Password' });
  else page(ph('Change password', 'Other devices are signed out when you change it.') + passwordForm(), { title: 'Password', narrow: true, crumbs: [['Account', '#/account'], ['Password']] });
  bindPassword();
});

/* ---- shared pages: account, notifications, announcements (every role) ---- */
R(/^\/account$/, async () => {
  const u = state.user, s = state.settings || {}, t = theme();
  page(ph('Account & preferences', 'Your profile and how the portal looks on this device.') + `<div class="g2"><div class="card"><div class="card-h"><h2>Profile</h2></div><div class="u-d-flex u-gap-14px u-ai-center u-mb-14px"><span class="u-w-48px u-h-48px u-fs-1rem avatar">${esc(initials(u.name))}</span><div><b>${esc(u.name)}</b><div class="mu">${esc(ROLE_LABEL[u.role])}</div></div></div>
    <dl class="kv"><dt>Email</dt><dd>${esc(u.email)}</dd>${u.student_number ? `<dt>Student number</dt><dd>${esc(u.student_number)}</dd>` : ''}<dt>School</dt><dd>${esc(s.school_name || '')}</dd><dt>Time zone</dt><dd>${esc(schoolTz())}</dd></dl>
    <p class="u-mt-14px help">Your name and email are managed by your school. Ask an administrator if they need to change.</p><a class="btn sec" href="#/password">${icon('lock', 'sm')} Change password</a></div>
    <div class="card"><div class="card-h"><h2>Appearance</h2></div><label class="f">Theme</label><div class="seg" role="group" aria-label="Theme">${THEMES.map(x => `<button type="button" data-th="${x}" aria-pressed="${t === x}">${icon(x === 'system' ? 'monitor' : x === 'light' ? 'sun' : 'moon', 'sm')} ${x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div>
    <label class="f">Text size</label><div class="seg"><button type="button" id="a-tsm">A− Smaller</button><button type="button" id="a-tsp">A+ Larger</button></div><p class="help">Saved on this device only.</p></div></div>`, { title: 'Account', narrow: true });
  $$('[data-th]').forEach(b => b.onclick = () => { setTheme(b.dataset.th); $$('[data-th]').forEach(x => x.setAttribute('aria-pressed', x === b)); });
  $('#a-tsm').onclick = () => bumpSize(-1); $('#a-tsp').onclick = () => bumpSize(1);
}, ['admin', 'teacher', 'student']);
R(/^\/notifications$/, async () => {
  loading(); const f = { page: 1, unread: '' };
  const draw = async () => {
    const r = await get('/api/notifications?' + qs_({ page: f.page, size: 20, unread: f.unread })); setUnread(r.unread);
    page(ph('Notifications', `${r.unread} unread.`, `<div class="seg"><button data-u="" aria-pressed="${!f.unread}">All</button><button data-u="1" aria-pressed="${f.unread === '1'}">Unread</button></div><button class="sec" id="ra" ${r.unread ? '' : 'disabled'}>${icon('check', 'sm')} Mark all read</button>`)
      + `<div class="card">${r.items.length ? r.items.map(n => `<div class="u-d-flex u-ai-center u-gap-6px">${notifItem(n).replace('class="notif', 'class="u-flex-1 notif')}<button class="iconbtn" data-dn="${n.id}" aria-label="Delete notification">${icon('trash', 'sm')}</button></div>`).join('') + pager(r.total, r.page, r.size) : empty('bell', 'No notifications', f.unread ? 'Everything is read.' : 'New exams, results and announcements will appear here.')}</div>`, { title: 'Notifications', narrow: true });
    $$('[data-u]').forEach(b => b.onclick = () => { f.unread = b.dataset.u; f.page = 1; draw(); });
    $$('[data-pg]').forEach(b => b.onclick = () => { f.page = +b.dataset.pg; draw(); });
    $$('[data-nid]').forEach(a => a.addEventListener('click', () => post(`/api/notifications/${a.dataset.nid}/read`).catch(() => {})));
    $$('[data-dn]').forEach(b => b.onclick = async () => { await del('/api/notifications/' + b.dataset.dn); draw(); });
    if ($('#ra')) $('#ra').onclick = async () => { await post('/api/notifications/read-all'); draw(); };
  };
  await draw();
}, ['admin', 'teacher', 'student']);
R(/^\/announcements$/, async () => {
  loading(); const f = { page: 1 }, admin = state.user.role === 'admin', AUD = { all: 'Everyone', students: 'Students', teachers: 'Teachers', staff: 'Staff (teachers and administrators)' };
  const draw = async () => {
    const r = await get('/api/notifications/announcements?page=' + f.page);
    page(ph('Announcements', admin ? 'Messages to students and staff. Each recipient also gets a notification.' : 'Messages from your school administration.', admin ? `<button id="na">${icon('plus', 'sm')} New announcement</button>` : '')
      + (r.items.length ? r.items.map(a => `<article class="card"><div class="row"><h2 class="u-m-0">${esc(a.title)}</h2><span class="tag">${esc(AUD[a.audience])}</span></div><div class="u-m-4px-0-10px xs">${esc(a.author)} · ${esc(fd(a.created))}${admin ? ` · ${a.recipients} recipients` : ''}</div><div class="u-ws-pre-wrap">${esc(a.body)}</div></article>`).join('') + pager(r.total, r.page, r.size)
        : `<div class="card">${empty('megaphone', 'No announcements yet', admin ? 'Post the first one to reach students and staff.' : 'Announcements from your school will appear here.')}</div>`), { title: 'Announcements', narrow: true });
    $$('[data-pg]').forEach(b => b.onclick = () => { f.page = +b.dataset.pg; draw(); });
    if ($('#na')) $('#na').onclick = async () => {
      if (await formDlg('New announcement', `<label class="f" for="aa">Audience</label><select id="aa" name="audience">${Object.entries(AUD).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
        <label class="f" for="at">Title</label><input id="at" name="title" required minlength="3" maxlength="160"><label class="f" for="ab">Message</label><textarea id="ab" name="body" required minlength="3" maxlength="4000" rows="6"></textarea>`,
        async b => { const x = await post('/api/notifications/announcements', b); toast(`Sent to ${x.recipients} people`); }, { ok: 'Publish' })) draw();
    };
  };
  await draw();
}, ['admin', 'teacher', 'student']);
