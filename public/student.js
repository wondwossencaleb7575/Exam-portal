/* Student: dashboard, instructions, exam player, results */
const S_ = ['student'];
// Unsent answers are buffered in this browser (eagle.pend.<attempt>) so a dropped connection never loses typing. They hold only the student's own typed
// answers (never questions or answer keys), are deleted once the server confirms the exam is submitted, and anything untouched for a week is deleted at start-up.
const PEND = 'eagle.pend.', PEND_T = 'eagle.pt.';
const dropPending = id => { try { localStorage.removeItem(PEND + id); localStorage.removeItem(PEND_T + id); } catch {} };
(function purgeOldPending() { try { const now = Date.now(); for (const k of Object.keys(localStorage)) if (k.startsWith(PEND_T) && now - Number(localStorage.getItem(k)) > 7 * 864e5) dropPending(k.slice(PEND_T.length)); } catch {} })();
const phaseLabel = { scheduled: 'Not open yet', active: 'Open', closed: 'Closed' };

// One exam card on the student dashboard: what it is, when, and the one action that makes sense right now.
function examCard(e) {
  let act = '', tone_ = '';
  if (e.cancelled) act = `<span class="mu">${icon('x', 'sm')} Cancelled${e.cancel_reason ? ': ' + esc(e.cancel_reason) : ''}</span>`;
  else if (e.in_progress_attempt) { act = `<a class="btn" href="#/s/attempt/${e.in_progress_attempt}">${icon('clock', 'sm')} Resume exam</a>`; tone_ = 'accent'; }
  else if (e.phase === 'active' && e.attempts_used < e.max_attempts) act = `<a class="btn" href="#/s/exam/${e.id}">${e.attempts_used ? 'Start another attempt' : 'View instructions'} ${icon('chevR', 'sm')}</a>`;
  else if (e.phase === 'scheduled') act = `<a class="btn sec" href="#/s/exam/${e.id}">Instructions</a>`;
  const r = e.result, res = r && (r.state === 'released' ? `<div class="gap" style="margin-top:10px"><b class="num" style="font-size:1.1rem">${num(r.score)} / ${num(r.total)}</b>${r.percent != null ? `<span class="mu">${r.percent}%</span>` : ''}${r.result ? badge(r.result === 'pass' ? 'pass' : 'fail', r.result === 'pass' ? 'Pass' : 'Not passed') : ''}${r.letter ? `<span class="tag">Grade ${esc(r.letter)}</span>` : ''}<a href="#/s/result/${e.last_attempt_id}">Details</a></div>`
    : r.state === 'provisional' ? `<div class="alert warn" style="margin-bottom:0">Provisional (objective questions only): <b>${num(r.score)} / ${num(r.total)}</b>. ${esc(r.note)}</div>` : r.state === 'awaiting' ? `<p class="mu" style="margin:10px 0 0">${icon('check', 'sm')} Submitted${e.last_submitted_at ? ' ' + esc(fd(e.last_submitted_at)) : ''}. Your result has not been released yet.</p>` : '');
  const st = e.cancelled ? badge('cancelled', 'Cancelled') : e.in_progress_attempt ? badge('in_progress', 'In progress') : badge(e.phase, phaseLabel[e.phase]);
  return `<div class="card"><div class="row" style="align-items:flex-start"><div style="min-width:0"><div class="xs">${esc(e.subject || 'Exam')}</div><h2 style="margin:2px 0 4px">${esc(e.title)}</h2>
    <div class="gap mu">${icon('clock', 'sm')} ${e.minutes} min <span aria-hidden="true">·</span> ${num(e.total_marks)} marks <span aria-hidden="true">·</span> attempt ${e.attempts_used}/${e.max_attempts}${e.access_code_required ? ` <span aria-hidden="true">·</span> ${icon('key', 'sm')} access code` : ''}</div>
    <div class="xs" style="margin-top:4px">${[e.opens ? (e.opens > Date.now() ? 'Opens ' : 'Opened ') + esc(fd(e.opens)) : e.phase === 'active' ? 'Open now' : '', e.closes ? (e.closes > Date.now() ? 'closes ' : 'closed ') + esc(fd(e.closes)) : ''].filter(Boolean).join(' · ')}</div></div>${st}</div>${res || ''}${act ? `<div style="margin-top:12px">${act}</div>` : ''}</div>`;
}
R(/^\/s$/, async () => {
  loading(); const [d, n] = await Promise.all([get('/api/student/exams'), get('/api/notifications?size=4').catch(() => null)]);
  if (n) setUnread(n.unread);
  const now = d.items.filter(e => !e.cancelled && (e.in_progress_attempt || (e.phase === 'active' && e.attempts_used < e.max_attempts)));
  const upcoming = d.items.filter(e => !e.cancelled && e.phase === 'scheduled').sort((a, b) => (a.opens || 0) - (b.opens || 0));
  const done = d.items.filter(e => !now.includes(e) && !upcoming.includes(e));
  const released = d.items.filter(e => e.result?.state === 'released' && e.result.percent != null);
  const avg = released.length ? Math.round(released.reduce((s, e) => s + e.result.percent, 0) / released.length * 10) / 10 : null;
  const first = (state.user.name || '').split(' ')[0];
  page(ph(`Hello, ${first}`, d.classes.length ? `${d.classes.map(c => esc(c.name)).join(', ')}` : 'You are not in any class yet. Ask your teacher to add you.', '', 'My exams')
    + `<div class="g4">${kpi('Available now', now.length, now.length ? 'Ready when you are' : 'Nothing to take right now', 'exam')}${kpi('Upcoming', upcoming.length, upcoming[0] ? 'Next: ' + esc(fd(upcoming[0].opens)) : 'Nothing scheduled', 'calendar')}${kpi('Completed', d.items.filter(e => e.attempts_used).length, `${released.length} result${released.length === 1 ? '' : 's'} released`, 'check')}${kpi('Average', avg == null ? '–' : avg + '%', avg == null ? 'Shown once results are released' : '<a href="#/s/performance">See your progress</a>', 'trend')}</div>
    <div class="g3" style="margin-top:16px"><div class="span2"><h2 style="margin-top:6px">Available now</h2>${now.map(examCard).join('') || `<div class="card">${empty('exam', 'No exam to take right now', 'When your teacher opens an exam for you it appears here.')}</div>`}
      ${upcoming.length ? `<h2 style="margin-top:22px">Upcoming</h2>${upcoming.map(examCard).join('')}` : ''}
      ${done.length ? `<h2 style="margin-top:22px">Completed</h2>${done.map(examCard).join('')}` : ''}</div>
      <div><div class="card"><div class="card-h"><h2>Notifications</h2><a class="mu" href="#/notifications">All</a></div>${n && n.items.length ? n.items.map(notifItem).join('') : '<p class="mu">You are all caught up.</p>'}</div>
      <div class="card"><h2>Before an exam</h2><ul class="list"><li><span class="ic">${icon('clock', 'sm')}</span><div class="d">The timer runs on the server. Refreshing never adds or removes time.</div></li><li><span class="ic">${icon('check', 'sm')}</span><div class="d">Answers save automatically. Watch the save indicator.</div></li><li><span class="ic">${icon('lock', 'sm')}</span><div class="d">Use one device. Opening the exam on a second device may be refused.</div></li></ul></div></div></div>`, { title: 'My dashboard' });
}, S_);

R(/^\/s\/results$/, async () => {
  loading(); const p = await get('/api/student/performance');
  page(ph('Results', 'Every result your teachers have released. ' + esc(p.rules))
    + `<div class="card pad0">${p.history.length ? `<div class="tw"><table><thead><tr><th>Exam</th><th>Subject</th><th>Submitted</th><th class="r">Score</th><th>Result</th><th></th></tr></thead><tbody>${p.history.map(h => `<tr><td><b>${esc(h.exam)}</b>${h.attempt_no > 1 ? ` <span class="xs">attempt ${h.attempt_no}</span>` : ''}</td><td class="mu">${esc(h.subject)}</td><td class="xs">${esc(fd(h.submitted_at))}</td><td class="r num">${num(h.score)}/${num(h.total)} · ${h.percent}%</td><td>${h.result ? badge(h.result === 'pass' ? 'pass' : 'fail', h.result === 'pass' ? 'Pass' : 'Not passed') : '–'}${h.letter ? ` <span class="tag">${esc(h.letter)}</span>` : ''}</td><td class="r n"><a class="btn sec sm" href="#/s/result/${h.attempt_id}">Details</a></td></tr>`).join('')}</tbody></table></div>`
      : `<div style="padding:8px 20px">${empty('grade', 'No released results yet', p.summary.awaiting_release ? `${p.summary.awaiting_release} submission${p.summary.awaiting_release === 1 ? ' is' : 's are'} waiting for your teacher to release results.` : 'Results appear here once your teacher releases them.')}</div>`}</div>`, { title: 'Results' });
}, S_);

R(/^\/s\/performance$/, async () => {
  loading(); const p = await get('/api/student/performance'), S = p.summary, pm = state.settings?.default_pass_mark ?? 50;
  const TN = { mcq: 'Multiple choice', tf: 'True / false', short: 'Short answer', numeric: 'Numerical', written: 'Written' };
  page(ph('My performance', esc(p.rules))
    + (!S.exams ? `<div class="card">${empty('trend', 'Nothing to show yet', 'Your progress appears here once your teachers release results.')}</div>` : `
    <div class="g4">${kpi('Exams with results', S.exams, `${S.passed} passed`, 'grade')}${kpi('Average', pctTxt(S.average), 'best attempt per exam', 'chart')}${kpi('Best result', pctTxt(S.best), '', 'star')}${kpi('Trend', S.trend == null ? '–' : `<span style="color:var(${S.trend >= 0 ? '--ok' : '--bad'})">${S.trend > 0 ? '+' : ''}${S.trend}</span>`, 'latest compared with your first exam', 'trend')}</div>
    <div class="card" style="margin-top:16px"><div class="card-h"><h2>Results over time</h2></div>${lineChart(p.trend.map(t => ({ label: t.label, short: t.label, value: t.percent })), { ref: pm, width: 1000, height: 220 })}</div>
    <div class="g2"><div class="card"><div class="card-h"><h2>By subject</h2></div>${hbars(p.subjects.map(x => ({ label: `${x.subject} (${x.exams})`, value: x.average })), { pass: pm })}</div>
      <div class="card"><div class="card-h"><h2>By question type</h2></div>${hbars(p.types.map(x => ({ label: TN[x.type] || x.type, value: x.percent })), { pass: pm })}</div></div>
    <div class="g2"><div class="card"><div class="card-h"><h2>Strengths</h2>${icon('star')}</div>${p.strengths.length ? `<ul class="list">${p.strengths.map(t => `<li><span class="ic ok">${icon('check', 'sm')}</span><div><div class="t">${esc(t.topic)}</div><div class="d">${t.percent}% of marks · ${t.questions} questions</div></div></li>`).join('')}</ul>` : '<p class="mu">Topics where you score 75% or more (with at least 3 questions) will appear here.</p>'}</div>
      <div class="card"><div class="card-h"><h2>Areas to improve</h2>${icon('target')}</div>${p.improve.length ? `<ul class="list">${p.improve.map(t => `<li><span class="ic warn">${icon('target', 'sm')}</span><div><div class="t">${esc(t.topic)}</div><div class="d">${t.percent}% of marks · ${t.questions} questions</div></div></li>`).join('')}</ul>` : '<p class="mu">No topic below 50% with enough questions. Keep it up.</p>'}</div></div>
    <div class="card"><div class="card-h"><h2>All topics</h2></div>${hbars(p.topics.map(t => ({ label: `${t.topic} (${t.questions})`, value: t.percent })), { pass: pm })}</div>`), { title: 'Performance' });
}, S_);

R(/^\/s\/exam\/(\d+)$/, async id => {
  loading(); const e = await get('/api/student/exams/' + id);
  if (e.in_progress_attempt) return (location.hash = '#/s/attempt/' + e.in_progress_attempt);
  const rel = { manual: 'Your teacher will release results after marking.', on_finalize: 'Results are released automatically once marking is complete.', immediate: 'Your score for objective questions appears right after you submit; the rest follows after marking.' }[e.release_mode];
  const can = e.phase === 'active' && e.attempts_used < e.max_attempts && !e.cancelled;
  page(ph(e.title, `${badge(e.cancelled ? 'cancelled' : e.phase, e.cancelled ? 'Cancelled' : phaseLabel[e.phase])}${e.opens ? ' &nbsp;' + (e.opens > Date.now() ? 'Opens ' : 'Opened ') + esc(fd(e.opens)) : ''}${e.closes ? ' · closes ' + esc(fd(e.closes)) : ''}`)
    + `<div class="g4">${kpi('Duration', e.minutes + ' min', 'starts when you press Start', 'clock')}${kpi('Questions', e.questions, num(e.total_marks) + ' marks in total', 'exam')}${kpi('Attempts', `${e.attempts_used}/${e.max_attempts}`, 'used / allowed', 'layers')}${kpi('Results', { manual: 'By teacher', on_finalize: 'After marking', immediate: 'Partly instant' }[e.release_mode], '', 'grade')}</div>
    ${e.cancelled ? `<div class="alert err">This exam was cancelled${e.cancel_reason ? ': ' + esc(e.cancel_reason) : ''}.</div>` : ''}
    ${e.instructions ? `<div class="card"><h2>Instructions from your teacher</h2><div class="stem" id="ins">${esc(e.instructions)}</div></div>` : ''}
    <div class="card"><h2>Before you begin</h2><ul class="list">
    <li><span class="ic">${icon('clock', 'sm')}</span><div class="d">The timer starts the moment you press <b>Start exam</b> and is kept by the server. Refreshing or closing the page does not pause it.</div></li>
    <li><span class="ic">${icon('check', 'sm')}</span><div class="d">Your answers are saved automatically. Watch the save indicator at the top of the screen.</div></li>
    <li><span class="ic">${icon('send', 'sm')}</span><div class="d">Submitting is final for that attempt. When time ends, your last saved answers are submitted automatically.</div></li>
    <li><span class="ic">${icon('grade', 'sm')}</span><div class="d">${esc(rel)}</div></li>
    <li><span class="ic">${icon('alert', 'sm')}</span><div class="d">If you lose your connection, keep the page open. Answers are kept on this device and sent when you reconnect. If a technical problem stops you, tell your teacher right away; they can extend your time or move your exam to another device.</div></li>
    <li><span class="ic">${icon('eye', 'sm')}</span><div class="d"><b>Monitoring notice:</b> the portal records only when this tab is hidden, goes offline, or the exam is opened in a second sign-in. Your teacher sees these as context, never as proof of misconduct. No camera, microphone or screen recording is used.</div></li></ul>
    ${e.access_code_required && can ? `<label class="f" for="acode">Access code <span class="opt-l">(your invigilator announces it in the room)</span></label><input id="acode" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" style="max-width:220px;font-family:var(--mono);letter-spacing:.12em">` : ''}
    <div class="alert err" id="er" role="alert" hidden></div><div class="gap" style="margin-top:16px"><button id="go" class="lg" ${can ? '' : 'disabled'}>Start exam ${icon('chevR', 'sm')}</button><a class="btn ghost" href="#/s">Back to dashboard</a></div></div>`, { title: e.title, narrow: true, crumbs: [['Dashboard', '#/s'], [e.title]] });
  $('#go').onclick = async ev => { const b = ev.currentTarget; if (e.access_code_required && !$('#acode').value.trim()) { $('#er').hidden = false; $('#er').textContent = 'Enter the access code first.'; $('#acode').focus(); return; }
    b.disabled = true; EagleLoader.begin({ context: 'exam', delay: 250 }); try { const d = await post(`/api/student/exams/${id}/start`, e.access_code_required ? { access_code: $('#acode').value.trim() } : {}); location.hash = '#/s/attempt/' + d.attempt.id; } catch (x) { EagleLoader.cancel(); $('#er').hidden = false; $('#er').textContent = x.message; b.disabled = false; } };
}, S_);

R(/^\/s\/attempt\/(\d+)$/, async id => {
  loading(); let d;
  try { d = await get('/api/student/attempts/' + id); } catch (e) { if (e.data?.finalized) { dropPending(id); toast(e.message); return (location.hash = '#/s/result/' + id); } throw e; }
  player(id, d);
}, S_);

function player(id, d) {
  const qs = d.questions, ans = {}, LK = PEND + id;
  qs.forEach(q => ans[q.id] = d.answers[q.id] ? { ...d.answers[q.id] } : { value: null, seq: 0, flagged: false });
  let pend = {}; try { pend = JSON.parse(localStorage.getItem(LK) || '{}'); } catch {}
  for (const [k, v] of Object.entries(pend)) { if (ans[k] && v.seq > ans[k].seq) ans[k] = { ...v }; else delete pend[k]; } // keep only buffered changes newer than the server's copy
  let off = d.attempt.serverNow - Date.now(), deadline = d.attempt.deadline, cur = 0, view = 'q', inflight = false, fails = 0, failKind = '', savedAt = 0, autoWait = 0, ft, closed = false, said = {};
  const persist = () => { try { localStorage.setItem(LK, JSON.stringify(pend)); localStorage.setItem(PEND_T + id, String(Date.now())); } catch {} };
  const answered = q => { const v = ans[q.id].value; return v != null && v !== '' && !(Array.isArray(v) && !v.length); };

  render(`<div class="xbar"><b id="xt"></b><div class="gap"><span class="save" id="sv" aria-live="polite"></span><span class="timer" id="tm" role="timer" aria-label="Time remaining"></span></div><div class="pg" aria-hidden="true"><i id="pgb"></i></div></div>
    <div id="off" class="alert warn" role="alert" hidden style="max-width:1100px;margin:10px auto">You appear to be offline. Keep this page open: answers are stored on this device and will be sent when you reconnect. They are <b>not</b> safely stored on the server until the indicator says saved.</div>
    <div class="xwrap"><main id="main"><div id="pane"></div></main><aside class="xside"><div class="card"><div class="card-h"><h2>Questions</h2><span class="xs" id="cnt"></span></div><div class="nav" id="nav"></div><div class="xlegend"><span><i class="a"></i>Answered</span><span><i></i>Not answered</span><span><i class="f"></i>Flagged</span></div>
    <button id="rv" class="block">${icon('send', 'sm')} Review &amp; submit</button></div></aside></div>`, { title: d.exam.title });
  $('#xt').textContent = d.exam.title;

  const setSave = (t, cls = '') => { const s = $('#sv'); if (s) { s.textContent = t; s.className = 'save ' + cls; } };
  const refreshNav = () => { $('#nav').innerHTML = qs.map((q, i) => `<button type="button" data-n="${i}" class="${answered(q) ? 'done' : ''} ${ans[q.id].flagged ? 'flag' : ''}" ${i === cur && view === 'q' ? 'aria-current="true"' : ''} aria-label="Question ${i + 1}, ${answered(q) ? 'answered' : 'not answered'}${ans[q.id].flagged ? ', flagged for review' : ''}">${i + 1}</button>`).join('');
    $('#pgb').style.width = qs.filter(answered).length / qs.length * 100 + '%'; $('#cnt').textContent = `${qs.filter(answered).length} of ${qs.length} answered`; };
  // The save indicator only says "saved" when the server confirmed every change. Each way of failing says what is actually wrong.
  const FAIL = { offline: 'Not saved: no connection. Kept on this device. Retrying…', server: 'Not saved: server problem. Kept on this device. Retrying…', busy: 'Not saved: server busy. Kept on this device. Retrying…', other: 'Not saved yet. Kept on this device. Retrying…' };
  const at = ms => { try { return new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: schoolTz() }).format(ms); } catch { return ''; } };
  const status = () => { if (!Object.keys(pend).length) setSave(inflight ? 'Saving…' : 'All answers saved' + (savedAt ? ' · ' + at(savedAt) : ''), 'ok'); else if (fails) setSave(FAIL[failKind] || FAIL.other, 'bad'); else setSave('Saving…'); };
  // Another tab or window saved a newer answer for the same question first: show the server's copy instead of pretending ours was saved.
  function adoptStale(list) {
    const moved = []; let curChanged = false;
    for (const x of list) {
      const q = qs.find(z => z.id === x.qid), a = q && ans[q.id]; if (!a) continue;
      if (pend[q.id] && pend[q.id].seq > x.seq) continue; // a newer change made here is still queued and will be sent next
      a.value = x.value; a.seq = x.seq; a.flagged = x.flagged; delete pend[q.id]; moved.push(qs.indexOf(q) + 1); if (qs[cur] === q && view === 'q') curChanged = true;
    }
    if (!moved.length) return;
    toast(`Question ${moved.join(', ')} ${moved.length > 1 ? 'were' : 'was'} changed in another tab or window. The newer saved answer was kept here.`, 'err'); announce('An answer was changed in another tab. The newer saved answer was kept.');
    refreshNav(); if (curChanged) showQ();
  }

  async function flush() {
    if (inflight || closed) return; const items = Object.entries(pend).map(([qid, v]) => ({ qid: +qid, value: v.value, seq: v.seq, flagged: v.flagged })); if (!items.length) return status();
    inflight = true; status();
    try {
      const r = await put(`/api/student/attempts/${id}/answers`, { items });
      for (const s of r.saved) if (pend[s.qid] && pend[s.qid].seq === s.seq) delete pend[s.qid];
      for (const x of r.rejected) delete pend[x.qid]; if (r.rejected.length) toast('Some answers were rejected by the server. Please re-enter them.', 'err');
      adoptStale(r.stale || []);
      off = r.serverNow - Date.now(); deadline = r.deadline; fails = 0; failKind = ''; savedAt = r.serverNow; persist();
    } catch (e) {
      if (e.data?.finalized) { closed = true; dropPending(id); toast(e.message); return (location.hash = '#/s/result/' + id); }
      if (e.data?.code === 'session_conflict') { inflight = false; return sessionConflict(e.message); } // another live device owns this attempt: stop retrying, explain, keep local answers
      fails++; failKind = e.network ? 'offline' : e.status === 429 ? 'busy' : e.status >= 500 ? 'server' : 'other'; clearTimeout(ft); ft = setTimeout(flush, Math.min(15000, 1000 * 2 ** fails));
    }
    inflight = false; status(); if (Object.keys(pend).length && !fails) setTimeout(flush, 300);
  }
  const queue = debounce(flush, 700);
  function change(q, value, flagged) {
    const a = ans[q.id]; a.value = value ?? a.value; if (value !== undefined) a.value = value; if (flagged !== undefined) a.flagged = flagged; a.seq++;
    pend[q.id] = { value: a.value, seq: a.seq, flagged: a.flagged }; persist(); setSave('Saving…'); refreshNav(); queue();
  }

  // The exam is open on another device (exam policy "one device per attempt"). Answers typed here stay on this device; nothing is overwritten.
  function sessionConflict(msg) {
    clearTimeout(ft); closed = true; setSave('Not saved: open on another device', 'bad');
    $('#pane').innerHTML = `<div class="card">${empty('lock', 'This exam is open on another device', esc(msg) + ' Answers you typed here are kept on this device.', '<button id="sct">Try again</button>')}</div>`;
    $('#sct').onclick = () => route();
  }
  function showQ() {
    view = 'q'; const q = qs[cur], a = ans[q.id], L = i => String.fromCharCode(65 + i); let ctl = '';
    if (q.type === 'mcq' || q.type === 'tf') {
      const t = q.multi ? 'checkbox' : 'radio', sel = new Set([].concat(a.value ?? []));
      ctl = `<fieldset><legend class="vh">Answer options for question ${cur + 1} of ${qs.length}</legend>${q.options.map((o, i) => `<label class="opt"><input type="${t}" name="a" value="${esc(o.id)}" ${sel.has(o.id) ? 'checked' : ''}><span>${q.type === 'mcq' ? `<b>${L(i)}.</b> ` : ''}${esc(o.text)}</span></label>`).join('')}</fieldset>${q.multi ? '<div class="mu">Select all that apply.</div>' : ''}`;
    } else if (q.type === 'short') ctl = `<label class="f" for="ai">Your answer</label><input id="ai" type="text" maxlength="500" autocomplete="off" value="${esc(a.value || '')}">`;
    else if (q.type === 'numeric') ctl = `<label class="f" for="ai">Your answer (a number${q.unit ? ', in ' + esc(q.unit) : ''})</label><div class="gap"><input id="ai" type="text" inputmode="decimal" maxlength="40" autocomplete="off" style="max-width:260px" value="${esc(a.value || '')}">${q.unit ? `<b>${esc(q.unit)}</b>` : ''}</div>`;
    else ctl = `<label class="f" for="ai">Your working and answer</label>${mathBar()}<textarea id="ai" rows="10" maxlength="20000">${esc(a.value || '')}</textarea><div class="mu">Tip: write maths between dollar signs, e.g. $x^2+1$.</div><div class="pv" id="pv" aria-label="Preview of your answer"></div>`;
    const TYP = { mcq: q.multi ? 'Choose all that apply' : 'Choose one answer', tf: 'True or false', short: 'Short answer', numeric: 'Numerical answer', written: 'Written answer' };
    $('#pane').innerHTML = `<div class="card"><div class="row"><span class="qn">${q.section ? esc(q.section) + ' · ' : ''}Question ${cur + 1} of ${qs.length}</span><span class="gap"><span class="tag">${TYP[q.type]}</span><span class="mu">${num(q.marks)} mark${q.marks === 1 ? '' : 's'}</span></span></div>
      <div class="stem">${esc(q.stem)}</div>${q.image_id ? `<img class="qimg" src="/api/images/${q.image_id}" alt="Diagram for question ${cur + 1}">` : ''}${ctl}
      <div class="row" style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border)"><div class="gap"><button class="sec" id="pv_" ${cur === 0 ? 'disabled' : ''}>${icon('chevL', 'sm')} Previous</button>${cur === qs.length - 1 ? `<button id="nx2">Review &amp; submit ${icon('chevR', 'sm')}</button><button id="nx" hidden></button>` : `<button id="nx">Next ${icon('chevR', 'sm')}</button>`}</div>
      <label class="chk"><input type="checkbox" id="fl" ${a.flagged ? 'checked' : ''}> Flag for review</label></div></div>`;
    math($('#pane')); refreshNav(); announce(`Question ${cur + 1} of ${qs.length}`);
    $('#pv_').onclick = () => { cur--; showQ(); }; $('#nx').onclick = () => { cur++; showQ(); }; if ($('#nx2')) $('#nx2').onclick = showReview; $('#fl').onchange = e => change(q, undefined, e.target.checked);
    if (q.type === 'mcq' || q.type === 'tf') $$('input[name=a]').forEach(i => i.onchange = () => change(q, q.multi ? $$('input[name=a]:checked').map(x => x.value) : i.value));
    else { const inp = $('#ai'), pv = $('#pv'), up = debounce(() => { pv.textContent = inp.value || '…'; math(pv); }, 250);
      inp.oninput = () => { change(q, inp.value); if (pv) up(); }; inp.onblur = flush; if (pv) { pv.textContent = inp.value || '…'; math(pv); bindMathBar($('#pane')); } }
  }
  function showReview() {
    view = 'r'; const un = qs.filter(q => !answered(q)).length, fl = qs.filter(q => ans[q.id].flagged).length;
    $('#pane').innerHTML = `<div class="card"><h1>Review your answers</h1><p>${un ? `<b>${un}</b> question${un > 1 ? 's are' : ' is'} unanswered.` : 'All questions are answered.'}${fl ? ` <b>${fl}</b> flagged for review.` : ''}</p>
      <div class="tw"><table><tr><th>#</th><th>Status</th><th></th></tr>${qs.map((q, i) => `<tr><td>${i + 1}</td><td>${answered(q) ? 'Answered' : '<b>Not answered</b>'}${ans[q.id].flagged ? ' · flagged' : ''}</td><td><button class="sec sm" data-g="${i}">Go to question</button></td></tr>`).join('')}</table></div>
      <div class="alert warn">Submitting is final for this attempt. You cannot change answers afterwards.</div><div class="row l"><button id="sub">Submit exam</button><button class="sec" id="bk">Keep working</button></div><div class="alert err" id="er" role="alert" hidden></div></div>`;
    refreshNav(); $$('[data-g]').forEach(b => b.onclick = () => { cur = +b.dataset.g; showQ(); }); $('#bk').onclick = showQ;
    $('#sub').onclick = async () => { if (await confirmDlg('Submit your exam?', un ? `You still have ${un} unanswered question${un > 1 ? 's' : ''}. This cannot be undone.` : 'This cannot be undone.', { ok: 'Yes, submit', danger: true })) submit(false); };
  }
  $('#nav').onclick = e => { const b = e.target.closest('[data-n]'); if (b) { cur = +b.dataset.n; showQ(); } };
  $('#rv').onclick = showReview;

  let submitting = false;
  async function submit(auto) {
    if (submitting || closed) return; submitting = true; clearTimeout(ft);
    if (auto) { $('#pane').innerHTML = '<div class="card"><h1>Time is up</h1><p><span class="spin"></span> Submitting your answers…</p><div class="alert err" id="er" role="alert" hidden></div></div>'; announce('Time is up. Submitting your answers.'); }
    for (let n = 0; ; n++) {
      try {
        const items = Object.entries(ans).filter(([k]) => pend[k]).map(([qid, v]) => ({ qid: +qid, value: v.value, seq: v.seq, flagged: v.flagged }));
        const r = await post(`/api/student/attempts/${id}/submit`, { items }); closed = true; dropPending(id);
        return render(`<main id="main" class="narrow"><div class="card" style="text-align:center;padding:36px 24px"><div class="ei" style="display:inline-grid;place-items:center;width:56px;height:56px;border-radius:50%;background:var(--ok-soft);color:var(--ok);margin-bottom:12px">${icon('check', 'lg')}</div><h1>Submission received</h1>
          <p class="mu" role="status">The server has accepted your submission${r.late || r.status === 'auto_submitted' ? ' (submitted automatically when time ended)' : ''}.</p>
          <p style="margin:18px 0">Receipt code<br><span class="pw" style="font-size:1.3rem;letter-spacing:.12em;padding:4px 12px">${esc(r.receipt)}</span></p><p class="xs">Received ${fd(r.submitted_at)}. Keep this code if you need to discuss your submission.</p><a class="btn" href="#/s">Back to my dashboard</a></div></main>`, { title: 'Submitted' });
      } catch (e) {
        if (e.status && e.status < 500 && e.status !== 429) { submitting = false; autoWait = Date.now() + 5000; const er = $('#er'), m = e.message + (auto ? ' Your saved answers are safe: the server also submits them automatically when time ends.' : ''); if (er) { er.hidden = false; er.textContent = m; } toast(e.message, 'err'); return; }
        if (!auto && n >= 2) { submitting = false; const er = $('#er'); if (er) { er.hidden = false; er.textContent = 'Could not reach the server. Your answers are kept on this device. Check your connection and press Submit again.'; } return; }
        await new Promise(r => setTimeout(r, Math.min(8000, 1000 * (n + 1)))); // when time is up we keep retrying
      }
    }
  }
  const clock = () => {
    const s = Math.max(0, Math.ceil((deadline - (Date.now() + off)) / 1000)), h = Math.floor(s / 3600), t = $('#tm'); if (!t) return;
    t.textContent = (h ? h + ':' : '') + String(Math.floor(s % 3600 / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); t.classList.toggle('low', s < 60);
    for (const m of [300, 60]) if (s <= m && s > m - 2 && !said[m]) { said[m] = 1; announce(`${m / 60} minute${m > 60 ? 's' : ''} remaining`); }
    if (s <= 0 && Date.now() >= autoWait) submit(true);
  };
  const timer = setInterval(clock, 500), poll = setInterval(flush, 20000);
  const ev = k => { if (!closed) post(`/api/student/attempts/${id}/events`, { kind: k }).catch(() => {}); };
  const onVis = () => ev(document.hidden ? 'hidden' : 'visible'), onOff = () => { $('#off').hidden = false; ev('offline'); }, onOn = () => { $('#off').hidden = true; fails = 0; flush(); ev('online'); };
  const onUnload = e => { if (!closed && Object.keys(pend).length) { e.preventDefault(); e.returnValue = ''; } };
  document.addEventListener('visibilitychange', onVis); addEventListener('offline', onOff); addEventListener('online', onOn); addEventListener('beforeunload', onUnload);
  cleanup = () => { clearInterval(timer); clearInterval(poll); clearTimeout(ft); document.removeEventListener('visibilitychange', onVis); removeEventListener('offline', onOff); removeEventListener('online', onOn); removeEventListener('beforeunload', onUnload); };
  if (!navigator.onLine) onOff();
  showQ(); clock(); status(); if (Object.keys(pend).length) flush();
}

R(/^\/s\/result\/(\d+)$/, async id => {
  loading(); const r = await get(`/api/student/attempts/${id}/result`), s = r.result;
  const body = s.state === 'released' ? `<div class="g3">${kpi('Score', `${num(s.score)} / ${num(s.total)}`, '', 'grade')}${kpi('Percent', s.percent != null ? s.percent + '%' : '–', `pass mark ${num(s.pass_mark)}%`, 'chart')}${kpi('Result', s.result ? (s.result === 'pass' ? 'Pass' : 'Not passed') : '–', s.letter ? 'Grade ' + esc(s.letter) : '', s.result === 'pass' ? 'check' : 'target')}</div>${r.items.map(i => {
    const L = x => [].concat(x ?? []), ids = new Set(L(i.answer)), cor = i.key ? new Set(L(i.key.correct)) : null;
    const shown = i.type === 'mcq' || i.type === 'tf' ? (i.options.filter(o => ids.has(o.id)).map(o => o.text).join('; ') || '—') : (i.answer || '—');
    return `<div class="card"><div class="row"><span class="qn">Question ${i.n}</span><b>${num(i.got)} / ${num(i.marks)}</b></div><div class="stem">${esc(i.stem)}</div>${i.image_id ? `<img class="qimg" src="/api/images/${i.image_id}" alt="">` : ''}
      <div><span class="mu">Your answer:</span> <span class="stem" style="display:inline">${esc(shown)}</span></div>
      ${cor ? `<div><span class="mu">Correct answer:</span> ${i.options.length ? esc(i.options.filter(o => cor.has(o.id)).map(o => o.text).join('; ')) : esc(i.key.accepted ? i.key.accepted.join(' / ') : i.key.value != null ? i.key.value : i.key.guide ? '(marked by your teacher)' : '')}</div>` : ''}
      ${i.explanation ? `<div class="alert info">${esc(i.explanation)}</div>` : ''}${i.feedback ? `<div class="alert info"><b>Teacher feedback:</b> ${esc(i.feedback)}</div>` : ''}</div>`; }).join('')}`
    : s.state === 'provisional' ? `<div class="card"><div class="alert warn">Provisional score (objective questions only): <b>${num(s.score)} / ${num(s.total)}</b><br>${esc(s.note)}</div></div>`
    : `<div class="card"><div class="alert info">Your submission was received${r.receipt ? ` (receipt <span class="pw">${esc(r.receipt)}</span>)` : ''}. Your result has not been released yet.</div></div>`;
  const wh = r.answers_withheld ? `<div class="alert info" role="status">${r.answers_withheld === 'in_progress' ? 'Correct answers will be shown once everyone has finished this exam.' : 'Correct answers will be shown after this exam closes for everyone, so that classmates who have not taken it yet are not given the answers.'}</div>` : '';
  page(ph(r.exam.title, `Submitted ${esc(fd(r.submitted_at))}${r.receipt ? ` · receipt <span class="pw">${esc(r.receipt)}</span>` : ''}`, s.state === 'released' ? `<button class="sec" data-download="/api/student/attempts/${id}/result.pdf">${icon('download', 'sm')} Download PDF</button>` : '') + `${wh}${body}`, { title: 'Result', narrow: true, crumbs: [['Results', '#/s/results'], [r.exam.title]] });
}, S_);

// Pass/fail and letter grade appear only for RELEASED results (the server sends them only in that state).
const passText = r => r.result ? ` · <b>${r.result === 'pass' ? 'Pass' : 'Not passed'}</b> (pass mark ${num(r.pass_mark)}%)${r.letter ? ` · Grade ${esc(r.letter)}` : ''}` : '';
