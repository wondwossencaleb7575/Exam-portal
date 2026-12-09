'use strict';
// `npm run check`: static checks that need no database (the project has no TypeScript or ESLint; this is its lint step).
//  1. every server and browser JavaScript file parses;
//  2. browser code has no constructs the Content-Security-Policy would block or that are unsafe (inline handlers, eval, new Function, document.write, javascript: URLs,
//     style="" attributes, <style> elements, setAttribute('style'), dynamically created <script>/<link> elements), and index.html has no inline script or style;
//  3. server code never logs request bodies, cookies or passwords, and never builds SQL from req.query/req.body by string concatenation of raw values into ORDER BY / LIMIT;
//  4. every migration registers itself in eagle.schema_migrations with its own version, and versions are unique and ordered;
//  5. every script and stylesheet referenced by index.html exists, and any that is ever loaded from another origin carries Subresource Integrity
//     (integrity="sha384-..." + crossorigin="anonymous"): today every one is same-origin, this keeps a future CDN link from slipping in unpinned;
//  6. no file contains something that looks like a real secret (Supabase service key, private key, Gmail app password).
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..'), problems = [];
const walk = (d, f = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git', 'katex', 'legacy'].includes(e.name)) continue; const p = path.join(d, e.name); e.isDirectory() ? walk(p, f) : f.push(p); } return f; };
const files = walk(root), rel = p => path.relative(root, p);
const js = files.filter(f => f.endsWith('.js'));
for (const f of js) { try { new vm.Script(fs.readFileSync(f, 'utf8').replace(/^#!.*/, ''), { filename: f }); } catch (e) { problems.push(`${rel(f)}: does not parse: ${e.message}`); } }
for (const f of js.filter(f => rel(f).startsWith('public' + path.sep))) {
  const t = fs.readFileSync(f, 'utf8');
  for (const [re, why] of [[/\son(click|change|input|submit|load|error|keydown|keyup|focus|blur|mouse\w+)\s*=\s*\\?["']/i, 'inline event handler (blocked by the CSP)'], [/\beval\s*\(/, 'eval()'], [/new Function\s*\(/, 'new Function()'], [/document\.write\s*\(/, 'document.write()'], [/href=["']javascript:/i, 'javascript: URL'],
    [/\sstyle\s*=\s*\\?["'`]/i, 'style="" attribute (blocked by the CSP: use a u- utility class, or data-w / data-h / data-bg, see applyStyleData in core.js)'],
    [/<style[\s>]/i, '<style> element (blocked by the CSP: put the rules in a stylesheet)'], [/setAttribute\(\s*['"]style['"]/, "setAttribute('style') (blocked by the CSP: set element.style.x instead)"],
    [/createElement\(\s*['"](script|link)['"]/, 'creates a <script>/<link> element at run time (would load code without index.html review / SRI)']])
    if (re.test(t)) problems.push(`${rel(f)}: ${why}`);
}
for (const f of js.filter(f => /^(lib|routes)[\\/]|^server\.js$/.test(rel(f)))) {
  const t = fs.readFileSync(f, 'utf8');
  if (/log\([^)]*req\.(body|headers|cookies)/.test(t)) problems.push(`${rel(f)}: logs request body/headers/cookies`);
  if (/(ORDER BY|LIMIT|OFFSET)[^`'"]*\$\{\s*req\.(query|body)/.test(t)) problems.push(`${rel(f)}: SQL built from raw request values`);
}
const mig = files.filter(f => /supabase[\\/]migrations[\\/]\d{14}_.+\.sql$/.test(f)).sort(), seen = new Set();
for (const f of mig) {
  const v = path.basename(f).split('_')[0], t = fs.readFileSync(f, 'utf8');
  if (seen.has(v)) problems.push(`${rel(f)}: duplicate migration version`); seen.add(v);
  if (!new RegExp(`insert into eagle\\.schema_migrations\\(version, name\\) values \\('${v}'`, 'i').test(t)) problems.push(`${rel(f)}: does not register itself as version ${v}`);
  if (/\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\s+eagle\.(users|attempts|answers|grades|exams)\b/i.test(t.replace(/--.*$/gm, '')) && v >= '20261201000000') problems.push(`${rel(f)}: destructive statement in a new migration`);
}
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(html)) problems.push('index.html: inline <script> (blocked by the CSP)');
if (/<style[\s>]|\sstyle\s*=|\son[a-z]+\s*=/i.test(html)) problems.push('index.html: inline style or event handler (blocked by the CSP)');
for (const m of html.matchAll(/<(script|link)\b[^>]*>/gi)) {
  const tag = m[0], url = (/\s(?:src|href)="([^"]+)"/i.exec(tag) || [])[1] || '';
  if (/^(https?:)?\/\//i.test(url) && !(/\sintegrity="sha(384|512)-[A-Za-z0-9+/=]+"/.test(tag) && /\scrossorigin="anonymous"/.test(tag))) problems.push(`index.html: ${url} is loaded from another origin without integrity="sha384-..." crossorigin="anonymous" (SRI)`);
}
for (const m of html.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css|png|webp|svg))"/g)) if (!m[1].startsWith('katex/') && !fs.existsSync(path.join(root, 'public', m[1]))) problems.push(`index.html references missing /${m[1]}`);
for (const f of files.filter(f => !/\.(png|webp|jpg|gz|ico)$/.test(f) && !rel(f).startsWith('tests') && fs.statSync(f).size < 2e6)) {
  const t = fs.readFileSync(f, 'utf8');
  if (/eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.eyJ[A-Za-z0-9_-]{20,}/.test(t)) problems.push(`${rel(f)}: contains what looks like a Supabase/JWT key`);
  if (/-----BEGIN (RSA |EC )?PRIVATE KEY-----/.test(t)) problems.push(`${rel(f)}: contains a private key`);
  if (/GMAIL_APP_PASSWORD=(?!your-google-app-password)[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\s?[a-z]{4}\b/.test(t)) problems.push(`${rel(f)}: contains what looks like a Gmail app password`);
}
if (problems.length) { console.error('check FAILED:\n  - ' + problems.join('\n  - ')); process.exit(1); }
console.log(`check passed: ${js.length} JavaScript files parse, ${mig.length} migrations registered, front end is CSP-safe, no secrets found.`);
