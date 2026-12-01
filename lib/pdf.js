'use strict';
// A small, dependency-free PDF writer for reports (results, analytics, result slips). It uses the 14 standard PDF fonts (Helvetica),
// which every PDF reader has, so files are tiny and nothing is downloaded. Limitation, stated honestly: the standard fonts cover Latin
// text only (Windows-1252). Other scripts (for example Amharic names) are replaced by "?" in the PDF; the CSV exports and the browser's
// own "Print / Save as PDF" keep every character. Values are always escaped; nothing in a report can inject PDF operators.
const W = 595.28, H = 841.89, M = 46; // A4 portrait, margins in points
// Helvetica advance widths (1/1000 em) for ASCII 32..126 (Adobe AFM). Bold is approximated as 6% wider.
const AFM = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
// Characters outside printable ASCII: common typographic ones are mapped, everything else becomes "?".
const MAP = { '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '·': '-', '•': '-', ' ': ' ', '−': '-', '×': 'x', '≤': '<=', '≥': '>=', '→': '->', '✓': 'v' };
const ascii = s => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e]/g, c => MAP[c] ?? (/[À-ÿ]/.test(c) ? c.normalize('NFD').replace(/[̀-ͯ]/g, '') : '?')).replace(/[^\x20-\x7e]/g, '?');
const width = (s, size, bold) => [...s].reduce((t, c) => t + (AFM[c.charCodeAt(0) - 32] || 556), 0) * size / 1000 * (bold ? 1.06 : 1);
const escPdf = s => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
function wrap(text, size, maxW, bold) {
  const words = ascii(text).split(' '), lines = []; let cur = '';
  for (const w0 of words) {
    let w = w0;
    while (width(w, size, bold) > maxW && w.length > 1) { // a single word longer than the column is cut
      let k = w.length; while (k > 1 && width(w.slice(0, k), size, bold) > maxW) k--;
      if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, k)); w = w.slice(k);
    }
    const t = cur ? cur + ' ' + w : w; if (width(t, size, bold) > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  lines.push(cur); return lines;
}
const when = (ms, tz = 'Africa/Addis_Ababa') => { if (!ms) return '-'; try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(ms) + ' (' + tz + ')'; } catch { return new Date(ms).toISOString(); } };
const rgb = h => { const n = parseInt(String(h).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(v => v.toFixed(3)).join(' '); };

// doc = { title, subtitle, meta: [[label, value]], sections?: [{ heading, text }], bars?: [{ title, items: [{ label, value, suffix }] , max }], tables: [{ title, head, rows, widths }], footer }
function build(doc) {
  const pages = []; let ops = [], y = H - M;
  const newPage = () => { if (ops.length) pages.push(ops); ops = []; y = H - M; };
  const ensure = h => { if (y - h < M + 24) newPage(); };
  const text = (x, yy, s, size = 10, bold = false, color = '#111827') => ops.push(`BT ${rgb(color)} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td (${escPdf(ascii(s))}) Tj ET`);
  const rect = (x, yy, w, h, color) => ops.push(`${rgb(color)} rg ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  const line = (x1, y1, x2, y2, color = '#d9dfe8') => ops.push(`${rgb(color)} RG 0.6 w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  // header band
  rect(0, H - 6, W, 6, '#1d4ed8');
  for (const l of wrap(doc.title || 'Report', 18, W - 2 * M, true)) { text(M, y - 18, l, 18, true, '#0b1f4d'); y -= 24; }
  if (doc.subtitle) { text(M, y - 10, doc.subtitle, 10, false, '#4b5563'); y -= 18; }
  y -= 6; line(M, y, W - M, y); y -= 14;
  for (const [k, v] of doc.meta || []) {
    const ls = wrap(v, 10, W - 2 * M - 130); ensure(14 * ls.length);
    text(M, y - 10, k, 9, true, '#4b5563'); ls.forEach((l, i) => text(M + 130, y - 10 - i * 13, l, 10)); y -= 14 * ls.length + 1;
  }
  for (const s of doc.sections || []) {
    y -= 10; ensure(40); text(M, y - 12, s.heading, 12, true, '#0b1f4d'); y -= 20;
    for (const l of wrap(s.text, 10, W - 2 * M)) { ensure(14); text(M, y - 10, l, 10); y -= 14; }
  }
  for (const b of doc.bars || []) {
    y -= 10; ensure(40); text(M, y - 12, b.title, 12, true, '#0b1f4d'); y -= 22;
    const max = b.max || Math.max(1, ...b.items.map(i => Number(i.value) || 0)), lw = 150, bw = W - 2 * M - lw - 60;
    for (const it of b.items) {
      ensure(16); const v = Number(it.value) || 0;
      text(M, y - 9, wrap(it.label, 9, lw - 8)[0], 9, false, '#374151'); rect(M + lw, y - 11, bw, 9, '#eceff4'); rect(M + lw, y - 11, Math.max(0.5, bw * Math.min(1, v / max)), 9, '#2563eb');
      text(M + lw + bw + 6, y - 9, (it.text ?? (Math.round(v * 10) / 10 + (it.suffix || ''))), 9, true); y -= 15;
    }
  }
  for (const t of doc.tables || []) {
    y -= 12; ensure(50); if (t.title) { text(M, y - 12, t.title, 12, true, '#0b1f4d'); y -= 22; }
    const total = (t.widths || t.head.map(() => 1)).reduce((a, b) => a + b, 0), cw = (t.widths || t.head.map(() => 1)).map(w => w / total * (W - 2 * M));
    const head = () => { rect(M, y - 16, W - 2 * M, 16, '#f6f7fa'); let x = M; t.head.forEach((h, i) => { text(x + 4, y - 11.5, wrap(h, 8, cw[i] - 8, true)[0], 8, true, '#4b5563'); x += cw[i]; }); y -= 18; };
    head();
    if (!t.rows.length) { text(M + 4, y - 10, t.empty || 'No data.', 9, false, '#6b7280'); y -= 16; }
    for (const row of t.rows) {
      const cells = row.map((c, i) => wrap(c, 9, cw[i] - 8)), h = Math.max(...cells.map(c => c.length)) * 11.5 + 5;
      if (y - h < M + 24) { newPage(); head(); }
      let x = M; cells.forEach((ls, i) => { ls.forEach((l, j) => text(x + 4, y - 10 - j * 11.5, l, 9)); x += cw[i]; });
      y -= h; line(M, y + 1, W - M, y + 1, '#eceff4');
    }
  }
  newPage();
  // page footers (page X of N)
  pages.forEach((p, i) => { p.push(`BT ${rgb('#6b7280')} rg /F1 8 Tf ${M} 24 Td (${escPdf(ascii(doc.footer || ''))}) Tj ET`, `BT ${rgb('#6b7280')} rg /F1 8 Tf ${(W - M - 60).toFixed(2)} 24 Td (${escPdf(`Page ${i + 1} of ${pages.length}`)}) Tj ET`); });
  // assemble the file: catalog, pages tree, two fonts, then one page + one content stream per page
  const objs = [];
  const add = s => { objs.push(s); return objs.length; };
  const cat = add(''), tree = add(''), f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const p of pages) {
    const body = p.join('\n'), c = add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[cat - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objs[tree - 1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R /Info << /Producer (Eagle Labs Exam Portal) >> >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const send = (res, name, buf) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${String(name).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)}.pdf"`, 'Cache-Control': 'no-store' }).send(buf);
module.exports = { build, send, when, ascii, wrap };
