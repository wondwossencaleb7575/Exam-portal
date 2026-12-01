'use strict';
// `npm run build`: prepares static files that a static host / CDN (Vercel) serves directly from public/.
// Copies the KaTeX renderer (CSS, fonts, script, auto-render) from node_modules into public/katex.
// The Express server ALSO serves /vendor/katex straight from node_modules, so local runs and Render work without this step.
const fs = require('fs'), path = require('path');
const src = path.join(__dirname, '..', 'node_modules', 'katex', 'dist'), out = path.join(__dirname, '..', 'public', 'katex');
if (!fs.existsSync(src)) { console.error('KaTeX is not installed. Run npm ci first.'); process.exit(1); }
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(path.join(out, 'contrib'), { recursive: true });
for (const f of ['katex.min.css', 'katex.min.js']) fs.copyFileSync(path.join(src, f), path.join(out, f));
fs.copyFileSync(path.join(src, 'contrib', 'auto-render.min.js'), path.join(out, 'contrib', 'auto-render.min.js'));
fs.cpSync(path.join(src, 'fonts'), path.join(out, 'fonts'), { recursive: true, filter: f => fs.statSync(f).isDirectory() || /\.woff2$/.test(f) });
console.log('build: copied KaTeX to public/katex');
