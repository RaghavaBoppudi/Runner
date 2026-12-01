// Shared page code: server calls, the top bar (scan, countdown, re-match progress), the ⌘K command bar and the
// paste-anywhere screen. Bundled with theme.js, dialogs.js and menus.js into /static/app.js (see src/ui.js).
'use strict';

// Buttons whose label changes hold both labels (<span class="bl" data-alt="Scanning…"><span>Scan</span></span>),
// so they never resize. setLabel swaps the visible one.
function setLabel(b, text) { const s = b.querySelector('.bl > span'); if (s) s.textContent = text; else b.textContent = text; }

async function post(url, data) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RuNvoids': '1' }, body: JSON.stringify(data || {}) });
  return r.json();
}
async function simple(url, data, btn, confirmText) {
  if (confirmText && !(await rvConfirm(confirmText))) return;
  if (btn) btn.disabled = true;
  const j = await post(url, data);
  if (j.ok) location.reload(); else { rvAlert(j.error || 'Failed'); if (btn) btn.disabled = false; }
}
// Switches: the knob finishes its slide before the reload; on failure it slides back.
async function flip(input, url, data) {
  const t0 = performance.now();
  input.style.pointerEvents = 'none';
  let j; try { j = await post(url, data); } catch (e) { j = { ok: false, error: e.message }; }
  if (!j.ok) { input.checked = !input.checked; input.style.pointerEvents = ''; rvAlert(j.error || 'Failed'); return; }
  const left = 160 - (performance.now() - t0);
  if (left > 0) await new Promise(r => setTimeout(r, left));
  location.reload();
}

// Scan: checks nvoids now and says what happened, without reloading (Queue pulls new drafts in place).
async function pollNow(b) {
  const msg = document.getElementById('scan-msg');
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.title = t; msg.classList.toggle('bad', !!bad); } };
  b.disabled = true; b.classList.add('busy'); setLabel(b, 'Scanning…');
  let j; try { j = await post('/api/poll'); } catch (e) { j = { ok: false, error: e.message }; }
  b.classList.remove('busy'); setLabel(b, 'Scan'); b.disabled = false;
  const err = !j.ok || j.error ? (j.error || 'Scan failed') : j.paused ? 'The watcher is paused.' : j.skipped ? 'A scan is already running.' : '';
  if (err) {
    say(/HTTP 52\d/.test(err) ? `nvoids is down (${err.match(/HTTP 52\d/)[0]})` : /fetch failed|ENOTFOUND|ECONN|timed? ?out|abort/i.test(err) ? 'Can’t reach nvoids' : err, true);
    return;
  }
  say(j.new || j.drafted ? `${j.new} new · ${j.drafted} drafted` : 'No new postings');
  if (j.drafted && typeof pullFresh === 'function') pullFresh();
  refreshBadge();
  setTimeout(() => say(''), 6000);
}
// Sync resumes: re-read the resume folder and re-match every draft against it. Edited drafts keep their text and
// resume. The progress then runs in the top bar (with Stop), as for any re-match.
async function syncResumes(b) {
  const msg = document.getElementById('scan-msg');
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.title = t; msg.classList.toggle('bad', !!bad); } };
  b.disabled = true; setLabel(b, 'Syncing…');
  let j; try { j = await post('/api/sync-resumes'); } catch (e) { j = { ok: false, error: e.message }; }
  setLabel(b, 'Sync Resumes'); b.disabled = false;
  if (!j.ok) { say(j.error || 'Sync failed', true); return; }
  if (!j.resumes) { say('No resumes found in the resume folder', true); return; }
  if (j.total) { location.reload(); return; }
  say(`${j.resumes} resumes · no drafts to re-match`); setTimeout(() => say(''), 6000);
}
// The Queue tab's count, from the server.
async function refreshBadge() {
  try {
    const { pending } = await (await fetch('/api/summary')).json();
    const tab = document.querySelector('.tabs a[href="/"]'); if (!tab) return;
    let b = tab.querySelector('b');
    if (!pending) { b?.remove(); return; }
    if (!b) { b = document.createElement('b'); tab.append(b); }
    b.textContent = pending;
  } catch { /* offline: keep the old count */ }
}

// Re-match runs in the background; the progress text updates in place.
async function stopRematch(b) {
  b.disabled = true;
  const j = await post('/api/rematch-stop');
  if (!j.ok) { rvAlert(j.error || 'Failed'); b.disabled = false; }
}
if (document.querySelector('[data-rm-text]')) {
  const label = (p) => p.running ? `${p.stopping ? 'Stopping…' : 'Re-matching…'} ${p.done}/${p.total}`
    : `${p.stopped ? 'Stopped at' : 'Re-matched'} ${p.done}/${p.total}${p.changed ? ` · ${p.changed} switched` : ''}`;
  const timer = setInterval(async () => {
    try {
      const p = await (await fetch('/api/rematch-progress')).json();
      for (const el of document.querySelectorAll('[data-rm-text]')) el.textContent = label(p);
      if (!p.running) { clearInterval(timer); document.querySelectorAll('[data-rm-stop]').forEach(el => el.remove()); }
    } catch { /* try again next tick */ }
  }, 1500);
}

async function testSend(b) {
  const { resumes } = await (await fetch('/api/resumes')).json();
  if (!resumes.length) { rvAlert('No resumes found. Add a .docx resume to your resume folder first.'); return; }
  const f = await rvChoose('Send a test email to your own address with which resume?', resumes.map(r => ({ value: r.folder, label: r.name })), resumes[0].folder, { ok: 'Send Test' });
  if (!f) return;
  b.disabled = true; const j = await post('/api/test-send', { folder: f }); b.disabled = false;
  rvAlert(j.ok ? 'Test email sent to your own address. Check your inbox.' : `Failed: ${j.error}`);
}

// "Apply anyway" on a low-fit posting (Postings): drafts it with your best resume; the row links to the draft.
async function applyAnyway(id, button) {
  button.disabled = true; setLabel(button, 'Drafting…');
  const r = await post(`/api/apply-anyway/${id}`);
  if (!r.ok) { button.disabled = false; setLabel(button, 'Apply Anyway'); rvAlert(r.error || 'Could not draft this posting'); return; }
  const done = document.createElement('a');
  done.href = `/?open=${r.app_id}`; done.textContent = `In Queue · ${r.score}%`;
  button.replaceWith(done);
  refreshBadge();
}

// Countdown to the next send.
const NEXT_AT = Number(document.body.dataset.nextAt || 0);
function tick() {
  for (const el of document.querySelectorAll('[data-countdown]')) {
    if (!NEXT_AT) { el.textContent = el.dataset.idle || '—'; continue; }
    const s = Math.max(0, Math.round((NEXT_AT - Date.now()) / 1000)), m = Math.floor(s / 60);
    el.textContent = NEXT_AT > Date.now() ? (m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`) : 'sending…';
  }
}
if (document.querySelector('[data-countdown]')) { setInterval(tick, 1000); tick(); }

// Filter boxes: <input type="search" data-filter="#list > .row"> hides rows that don't contain every word typed.
(() => {
  const text = new WeakMap();
  const textOf = (el) => { let t = text.get(el); if (t === undefined) { t = el.textContent.toLowerCase(); text.set(el, t); } return t; };
  let frame = 0;
  document.addEventListener('input', (e) => {
    const box = e.target instanceof Element ? e.target.closest('input[data-filter]') : null;
    if (!box) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
      for (const row of document.querySelectorAll(box.dataset.filter)) row.hidden = !words.every(w => textOf(row).includes(w));
    });
  });
})();

const typingIn = (el) => el instanceof Element && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) && el.type !== 'checkbox';

// ── Paste anywhere ──────────────────────────────────────────────────────────
// Paste a job description anywhere outside a text field (or press n in the Queue, or choose it in ⌘K): this screen
// shows the JD beside what RuNvoids read from it — recruiter, role, location — and any duplicate, before anything is
// saved. Fix a field if it's wrong, then Create Draft (⌘↩). Duplicates never block: every option stays open.
const Paste = (() => {
  let dlg, jd, to, title, loc, dup, msg, create, timer = 0, ctl = null, lastDup = null;
  const edited = new Set();   // fields you typed in keep your value; the others follow the JD

  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'sheet';
    dlg.setAttribute('aria-labelledby', 'ps-title');
    dlg.innerHTML = `<header><h2 id="ps-title">New draft from a job description</h2><span class="sub">Paste anywhere to open this · ⌘↩ creates the draft · Esc closes</span></header>
<div class="cols"><textarea id="ps-jd" placeholder="Paste the whole posting, including the recruiter’s signature and email" aria-label="Job description"></textarea>
<div class="parsed"><div class="sec">Read from the JD</div>
 <div class="fields">
  <label for="ps-to">Recruiter</label><input id="ps-to" type="email" placeholder="No email found: type it">
  <label for="ps-title-in">Role</label><input id="ps-title-in" type="text">
  <label for="ps-loc">Location</label><input id="ps-loc" type="text" placeholder="None">
 </div>
 <div class="dupwarn" id="ps-dup" role="alert" hidden><div class="dw-head"></div><div class="dw-detail"></div><div class="dw-btns"></div></div>
 <p class="hint">Rules that would skip an nvoids posting (W2-only, low match) show as warnings on the draft instead, since you chose this job.</p>
</div></div>
<footer><span class="msg" id="ps-msg" role="status"></span><span class="sp"></span><button type="button" data-close>Cancel</button><button type="button" class="primary" id="ps-create">Create Draft</button></footer>`;
    document.body.append(dlg);
    [jd, to, title, loc, dup, msg, create] = ['#ps-jd', '#ps-to', '#ps-title-in', '#ps-loc', '#ps-dup', '#ps-msg', '#ps-create'].map(s => dlg.querySelector(s));
    dlg.querySelector('[data-close]').onclick = () => dlg.close();
    jd.addEventListener('input', () => schedule());
    for (const f of [to, title, loc]) f.addEventListener('input', () => { edited.add(f); schedule(); });
    create.onclick = () => submit();
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !create.hidden && !create.disabled) { e.preventDefault(); submit(); } });
  }

  function open(text = '') {
    if (!dlg) build();
    edited.clear();
    for (const f of [to, title, loc]) f.value = '';
    jd.value = text; jd.scrollTop = 0; dup.hidden = true; create.hidden = false; say('');
    if (!dlg.open) dlg.showModal();
    (text ? create : jd).focus();
    if (text) preview();
  }

  function say(t, err) { msg.textContent = t; msg.classList.toggle('err', !!err); }
  function schedule() { clearTimeout(timer); timer = setTimeout(preview, 250); }
  const fields = () => ({ jd_text: jd.value, to_email: edited.has(to) ? to.value : '', title: edited.has(title) ? title.value : '', location: edited.has(loc) ? loc.value : '' });

  async function preview() {
    ctl?.abort(); ctl = new AbortController();
    let p;
    try { p = await (await fetch('/api/manual/preview', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'X-RuNvoids': '1' }, body: JSON.stringify(fields()) })).json(); }
    catch (e) { if (e.name !== 'AbortError') say('Could not read the JD', true); return; }
    if (p.short) { say(jd.value.trim() ? 'This looks too short for a full job description.' : ''); showDup(null); return; }
    if (!edited.has(to)) to.value = p.to_email || '';
    if (!edited.has(title)) title.value = p.title || '';
    if (!edited.has(loc)) loc.value = p.location || '';
    say(p.blocked ? `${p.to_email} is on your Blocked list (“${p.blocked}”).` : !p.valid_to ? 'No recruiter email found in the JD: type it in.' : '', Boolean(p.blocked || !p.valid_to));
    create.disabled = Boolean(p.blocked);
    showDup(p.duplicate);
  }

  // A duplicate gets a loud warning and two ways forward, both ending in a draft you review: add it anyway, or
  // replace the earlier email when that one hasn't gone out. Nothing is queued from here.
  function showDup(j) {
    lastDup = j;
    dup.hidden = !j; create.hidden = Boolean(j);
    if (!j) return;
    dup.querySelector('.dw-head').textContent = j.headline;
    dup.querySelector('.dw-detail').textContent = j.error;
    const btns = dup.querySelector('.dw-btns'); btns.replaceChildren();
    const mk = (label, cls, tip, fn) => { const x = document.createElement('button'); x.type = 'button'; x.className = cls; x.textContent = label; x.title = tip; x.onclick = fn; btns.append(x); };
    mk('Create Draft Anyway', 'primary', `Add it as a new follow-up draft (#${j.prior_id} is kept). You review it before it goes out.`, () => submit('force'));
    if (j.replaceable) mk('Replace and Add', '', `Cancel #${j.prior_id} and add this JD instead, matched against your current resumes`, async () => {
      if (await rvConfirm(`Cancel #${j.prior_id} and use this JD instead? It becomes a new draft for you to approve.`, { ok: 'Replace' })) submit('replace');
    });
  }

  // Every way out of this screen ends in a draft you review on the Queue.
  async function submit(mode) {
    const busy = [create, ...dup.querySelectorAll('button')];
    busy.forEach(x => x.disabled = true); say('Matching resumes…');
    const body = { ...fields(), to_email: to.value, title: title.value, location: loc.value, replace: mode === 'replace', force: mode === 'force' };
    let j; try { j = await post('/api/manual', body); } catch (e) { j = { ok: false, error: e.message }; }
    busy.forEach(x => x.disabled = false);
    if (j.ok && j.duplicate) { say(''); showDup(j); return; }   // a duplicate appeared since the preview
    if (!j.ok) { say(j.error || 'Failed', true); return; }
    location.href = `/?open=${j.app_id}`;
  }

  document.addEventListener('paste', (e) => {
    if (typingIn(e.target) || document.querySelector('dialog[open]')) return;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text.trim().length < 80) return;   // a word or a link, not a job description
    e.preventDefault();
    open(text);
  });
  if (new URLSearchParams(location.search).has('paste')) addEventListener('DOMContentLoaded', () => open());
  return { open, get dup() { return lastDup; } };
})();

// ── ⌘K command bar ──────────────────────────────────────────────────────────
// Go anywhere, run any action, or search everything (emails, names, phones, companies, job numbers).
const Palette = (() => {
  let dlg, input, list, items = [], active = 0;
  const flag = (k) => document.body.dataset[k] === '1';
  const go = (href) => () => { location.href = href; };
  const commands = () => [
    ['New draft from a job description', 'n', () => { dlg.close(); Paste.open(); }],
    ['Queue', 'g q', go('/')], ['Sent', 'g s', go('/sent')], ['Settings', 'g ,', go('/settings')],
    ['Log', '', go('/logs')], ['Postings read from nvoids', '', go('/scraped')], ['Sent_History.md', '', go('/history')],
    ['Scan nvoids now', '', () => { dlg.close(); const b = document.querySelector('[data-scan]'); if (b) pollNow(b); }],
    [flag('sendPaused') ? 'Resume sending' : 'Pause sending', '', () => simple('/api/pause-sending', { on: !flag('sendPaused') })],
    [flag('dryRun') ? 'Turn dry run off (really send)' : 'Turn dry run on (send nothing)', '', () => simple('/api/dry-run', { on: !flag('dryRun') })],
    [flag('watcherPaused') ? 'Resume the nvoids watcher' : 'Pause the nvoids watcher', '', () => simple('/api/pause-watcher', { on: !flag('watcherPaused') })],
    ['Rescue missed postings…', '', go('/settings#watcher')],
    ['Send a test email to yourself…', '', () => { dlg.close(); testSend(document.createElement('button')); }],
    ['Sync resumes (re-read them and re-match every draft)', '', () => { dlg.close(); const b = document.querySelector('[data-sync]'); if (b) syncResumes(b); }],
    ['Switch light / dark (until your Mac next switches)', '', () => { document.querySelector('[data-theme-toggle]')?.click(); dlg.close(); }],
    ['Export sent emails (CSV)', '', go('/export/applications.csv')], ['Export postings (CSV)', '', go('/export/jobs.csv')], ['Export log (CSV)', '', go('/export/events.csv')],
  ];

  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'palette';
    dlg.innerHTML = '<input type="text" placeholder="Search emails, recruiters, phones, jobs… or type a command" aria-label="Command or search" autocomplete="off"><ul role="listbox"></ul>';
    document.body.append(dlg);
    input = dlg.querySelector('input'); list = dlg.querySelector('ul');
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; paint(); }
      else if (e.key === 'Enter') { e.preventDefault(); items[active]?.[2](); }
    });
    list.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) items[Number(li.dataset.i)][2](); });
    list.addEventListener('pointermove', (e) => { const li = e.target.closest('li'); if (li && Number(li.dataset.i) !== active) { active = Number(li.dataset.i); paint(); } });
  }
  function render() {
    const q = input.value.trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean);
    items = commands().filter(([label]) => words.every(w => label.toLowerCase().includes(w)));
    if (q) items.push([`Search for “${q}”`, '↩', go(`/search?q=${encodeURIComponent(q)}`)]);
    active = 0;
    list.innerHTML = '';
    items.forEach(([label, key], i) => {
      const li = document.createElement('li'); li.dataset.i = i; li.setAttribute('role', 'option');
      li.append(label);
      if (key) { const s = document.createElement('span'); s.className = 'sub'; s.textContent = key; li.append(s); }
      list.append(li);
    });
    paint();
  }
  function paint() { list.querySelectorAll('li').forEach((li, i) => { li.classList.toggle('active', i === active); if (i === active) li.scrollIntoView({ block: 'nearest' }); }); }
  function open(q = '') {
    if (!dlg) build();
    input.value = q; active = 0; render();
    dlg.showModal(); input.focus();
  }
  return { open };
})();

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); Palette.open(); return; }
  if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && !typingIn(e.target) && !document.querySelector('dialog[open]')) { e.preventDefault(); Paste.open(); }
});
document.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target.closest('[data-palette], [data-paste]') : null;
  if (!t) return;
  if (t.matches('[data-palette]')) Palette.open(); else Paste.open();
});

// Boards tab: a plain click asks the server to open the search in Firefox; ⌘/Ctrl/Shift/middle-click keep the
// browser's own behaviour. If the server can't open Firefox, say why and open it here instead.
function openBoard(e, i) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return true;
  const href = e.currentTarget.href;
  post('/api/open-board', { i }).then(j => { if (!j.ok) { rvAlert(j.error || 'Could not open Firefox'); window.open(href, '_blank', 'noopener'); } })
    .catch(() => window.open(href, '_blank', 'noopener'));
  return false;
}

// Phones: Queue and Sent show the list or the open item, not both. Opening an item from the list pushes a history
// step, so the Back button, the browser's Back and the iOS edge swipe all return to the list.
const narrowScreen = matchMedia('(width < 760px)');
function showDetail() {
  const split = document.querySelector('.split');
  if (!split || !narrowScreen.matches || split.classList.contains('detail')) return;
  split.classList.add('detail');
  history.pushState({ rvDetail: 1 }, '', location.href);
  split.querySelector('.pane-body')?.scrollTo?.(0, 0);
}
addEventListener('popstate', () => document.querySelector('.split')?.classList.remove('detail'));
document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element) || !e.target.closest('[data-back]')) return;
  if (history.state?.rvDetail) history.back(); else document.querySelector('.split')?.classList.remove('detail');
});
narrowScreen.addEventListener('change', () => { if (!narrowScreen.matches) document.querySelector('.split')?.classList.remove('detail'); });

// Resizable columns. Each .gutter[data-resize=key] sets the CSS variable --key on <html>, so a draft card loaded
// later picks up the same width. List widths are kept in px; the draft split as a % of its own width (the pane
// changes size when the list does). Saved in localStorage; double-click a gutter to reset it.
(() => {
  const STORE = 'rv-cols', root = document.documentElement;
  const LIMITS = { 'queue-list': [240, 360], 'sent-list': [280, 360], 'draft-main': [320, 280] };   // [min, keep for the rest]
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch { /* nothing saved or storage blocked */ }
  for (const [k, v] of Object.entries(saved)) if (LIMITS[k] && typeof v === 'string') root.style.setProperty(`--${k}`, v);
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* storage blocked */ } };

  function set(g, px) {
    const key = g.dataset.resize, box = g.parentElement.getBoundingClientRect(), [min, rest] = LIMITS[key];
    const w = Math.round(Math.max(min, Math.min(box.width - rest, px)));
    const v = key === 'draft-main' ? `${(100 * w / box.width).toFixed(2)}%` : `${w}px`;
    root.style.setProperty(`--${key}`, v); saved[key] = v;
    g.setAttribute('aria-valuenow', String(w));
  }
  const edge = (g) => g.getBoundingClientRect().left + g.offsetWidth / 2 - g.parentElement.getBoundingClientRect().left;

  document.addEventListener('pointerdown', (e) => {
    const g = e.target instanceof Element ? e.target.closest('.gutter[data-resize]') : null;
    if (!g || e.button !== 0) return;
    e.preventDefault();
    const grab = e.clientX - g.parentElement.getBoundingClientRect().left - edge(g);   // keep the grab offset: no jump
    g.setPointerCapture(e.pointerId); g.classList.add('dragging'); root.classList.add('resizing');
    let frame = 0, x = e.clientX;
    const move = (ev) => { x = ev.clientX; if (!frame) frame = requestAnimationFrame(() => { frame = 0; set(g, x - g.parentElement.getBoundingClientRect().left - grab); }); };
    const end = () => {
      cancelAnimationFrame(frame); g.classList.remove('dragging'); root.classList.remove('resizing'); save();
      g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', end); g.removeEventListener('pointercancel', end);
    };
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
  });
  document.addEventListener('dblclick', (e) => {
    const g = e.target instanceof Element ? e.target.closest('.gutter[data-resize]') : null;
    if (!g) return;
    root.style.removeProperty(`--${g.dataset.resize}`); delete saved[g.dataset.resize]; save();
  });
  document.addEventListener('keydown', (e) => {
    const g = e.target instanceof Element ? e.target.closest('.gutter[data-resize]') : null;
    if (!g || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); e.stopPropagation();
    set(g, edge(g) + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 64 : 16)); save();
  }, true);
})();
