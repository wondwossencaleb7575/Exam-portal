'use strict';
// Exam blueprints: the intended share of marks per subject, topic or difficulty, compared with what the exam actually contains.
// A blueprint never blocks publishing on its own; it shows the teacher where the paper drifts from the plan (and by how much).
const { fail } = require('./http');
const DIMS = ['subject', 'topic', 'difficulty'];
const TOLERANCE = 5; // percentage points either side of the target still counts as "on plan"

// Validate a blueprint sent by the browser. Returns a clean array or throws a 400 with a plain message.
function clean(v) {
  if (v == null || v === '') return [];
  const a = Array.isArray(v) ? v : fail('The blueprint must be a list.');
  if (a.length > 30) fail('A blueprint can have at most 30 rows.');
  const seen = new Set(), out = [];
  for (const r of a) {
    const dim = DIMS.includes(r?.dim) ? r.dim : fail('Each blueprint row needs a dimension: subject, topic or difficulty.');
    const key = String(r?.key ?? '').trim().slice(0, 60); if (!key) fail('Each blueprint row needs a name (for example Algebra).');
    if (dim === 'difficulty' && !['easy', 'medium', 'hard'].includes(key.toLowerCase())) fail('Difficulty rows must be easy, medium or hard.');
    const percent = Math.round(Number(r?.percent) * 10) / 10; if (!(percent > 0 && percent <= 100)) fail(`"${key}": the share must be between 0 and 100 percent.`);
    const id = dim + ':' + key.toLowerCase(); if (seen.has(id)) fail(`"${key}" appears twice in the blueprint.`); seen.add(id);
    out.push({ dim, key: dim === 'difficulty' ? key.toLowerCase() : key, percent });
  }
  for (const d of DIMS) { const t = out.filter(r => r.dim === d).reduce((s, r) => s + r.percent, 0); if (t > 100.05) fail(`The ${d} shares add up to ${Math.round(t * 10) / 10}%, more than 100%.`); }
  return out;
}

// Compare a blueprint with the exam's questions. `subjectName(id)` resolves subject ids; `fallbackSubject` is the exam's own subject.
function compare(blueprint, questions, { subjectName = () => null, fallbackSubject = null } = {}) {
  const total = questions.reduce((s, q) => s + (Number(q.marks) || 0), 0);
  const valueOf = (q, dim) => dim === 'topic' ? String(q.topic || '').trim() : dim === 'difficulty' ? String(q.difficulty || 'medium') : (subjectName(q.subject_id) || fallbackSubject || '');
  const rows = blueprint.map(b => {
    const marks = questions.filter(q => valueOf(q, b.dim).toLowerCase() === b.key.toLowerCase()).reduce((s, q) => s + (Number(q.marks) || 0), 0);
    const actual = total > 0 ? Math.round(marks / total * 1000) / 10 : 0, diff = Math.round((actual - b.percent) * 10) / 10;
    return { ...b, marks: Math.round(marks * 100) / 100, actual, diff, status: Math.abs(diff) <= TOLERANCE ? 'on_plan' : diff < 0 ? 'under' : 'over' };
  });
  // Marks that no row of a dimension covers (only reported for dimensions the blueprint uses).
  const uncovered = DIMS.filter(d => blueprint.some(b => b.dim === d)).map(d => {
    const keys = new Set(blueprint.filter(b => b.dim === d).map(b => b.key.toLowerCase()));
    const marks = questions.filter(q => !keys.has(valueOf(q, d).toLowerCase())).reduce((s, q) => s + (Number(q.marks) || 0), 0);
    return { dim: d, marks: Math.round(marks * 100) / 100, percent: total > 0 ? Math.round(marks / total * 1000) / 10 : 0 };
  }).filter(u => u.marks > 0);
  return { total_marks: Math.round(total * 100) / 100, tolerance: TOLERANCE, rows, uncovered, on_plan: rows.every(r => r.status === 'on_plan') && !uncovered.length };
}
const warnings = cmp => [...cmp.rows.filter(r => r.status !== 'on_plan').map(r => `Blueprint: ${r.key} (${r.dim}) is ${r.actual}% of the marks; the plan says ${r.percent}%.`),
  ...cmp.uncovered.map(u => `Blueprint: ${u.percent}% of the marks are in no ${u.dim} row of the plan.`)];
module.exports = { clean, compare, warnings, DIMS, TOLERANCE };
