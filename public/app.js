// Shared page code: server calls, the top bar (scan, countdown, re-match progress), the ⌘K command bar and the
// paste-anywhere screen. Bundled with theme.js, dialogs.js and menus.js into /static/app.js (see src/ui.js).
'use strict';

// Buttons whose label changes hold both labels (<span class="bl" data-alt="Scanning…"><span>Scan</span></span>),
// so they never resize. setLabel swaps the visible one.
function setLabel(b, text) { const s = b.querySelector('.bl > span'); if (s) s.textContent = text; else b.textContent = text; }

async function post(url, data) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Runner': '1' }, body: JSON.stringify(data || {}) });
  return r.json();
}
async function simple(url, data, btn, confirmText) {
  if (confirmText && !(await rvConfirm(confirmText))) return;
  if (btn) btn.disabled = true;
  const j = await post(url, data);
  if (j.ok) location.reload(); else { rvAlert(j.error || 'Failed'); if (btn) btn.disabled = false; }
}
// Switches: the knob finishes its slide before the reload; on failure it slides back. invert: the switch shows the
// opposite of the setting it sends (Send approved emails on = sending not paused).
async function flip(input, url, invert) {
  const t0 = performance.now();
  input.style.pointerEvents = 'none';
  let j; try { j = await post(url, { on: invert ? !input.checked : input.checked }); } catch (e) { j = { ok: false, error: e.message }; }
  if (!j.ok) { input.checked = !input.checked; input.style.pointerEvents = ''; rvAlert(j.error || 'Failed'); return; }
  const left = 160 - (performance.now() - t0);
  if (left > 0) await new Promise(r => setTimeout(r, left));
  location.reload();
}

// Refresh listings: checks nvoids and Dice together and says what happened, without reloading
// (Queue pulls new drafts in place).
function describeSource(label, r) {
  if (!r || r.off) return '';
  if (r.error) {
    return /HTTP 52\d/.test(r.error) ? `${label} is down (${r.error.match(/HTTP 52\d/)[0]})`
      : /fetch failed|ENOTFOUND|ECONN|timed? ?out|abort/i.test(r.error) ? `Can’t reach ${label}`
      : `${label}: ${r.error}`;
  }
  if (r.paused) return `${label} watcher paused`;
  if (r.skipped) return `${label} check already running`;
  if (r.breaker) return `${label} check backing off after failures`;
  const drafted = r.drafted || 0, found = r.new ?? 0;
  return found || drafted ? `${label}: ${found} new · ${drafted} drafted` : `${label}: nothing new`;
}
async function refreshListings(b) {
  const msg = document.getElementById('scan-msg');
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.title = t; msg.classList.toggle('bad', !!bad); } else if (bad && t) rvAlert(t); };
  b.disabled = true; b.classList.add('busy'); setLabel(b, 'Refreshing…');
  let j; try { j = await post('/api/poll'); } catch (e) { j = { ok: false, error: e.message }; }
  b.classList.remove('busy'); setLabel(b, 'Refresh'); b.disabled = false;
  if (!j.ok || j.error) { say(j.error || 'Refresh failed', true); return; }

  const parts = [describeSource('nvoids', j.nvoids), describeSource('Dice', j.dice)].filter(Boolean);
  const bad = Boolean(j.nvoids?.error || j.dice?.error);
  say(parts.join(' · ') || 'No new postings', bad);
  if ((j.nvoids?.drafted || j.dice?.drafted) && typeof pullFresh === 'function') pullFresh();
  refreshBadge();
  setTimeout(() => say(''), 6000);
}
// Sync resumes: re-read the resume folder, re-match every draft against it, and re-score every Apply on Dice /
// Low resume fit posting the same way. Edited drafts keep their text and resume. The Queue's progress then runs
// in the top bar (with Stop), as for any re-match; the Dice side is quick enough to just report when it's done.
async function syncResumes(b) {
  const msg = document.getElementById('scan-msg');
  const say = (t, bad) => { if (msg) { msg.textContent = t; msg.title = t; msg.classList.toggle('bad', !!bad); } else if (t) rvAlert(t); };
  b.disabled = true; setLabel(b, 'Syncing…');
  let j; try { j = await post('/api/sync-resumes'); } catch (e) { j = { ok: false, error: e.message }; }
  setLabel(b, 'Sync Resumes'); b.disabled = false;
  if (!j.ok) { say(j.error || 'Sync failed', true); return; }
  if (!j.resumes) { say('No resumes found in the resume folder', true); return; }
  const dice = j.dice || { rescored: 0, changed: 0 };
  if (j.total || dice.changed) { location.reload(); return; }   // Queue re-matching in the background, or a Dice posting's pick/status moved
  say(dice.rescored ? `${j.resumes} resumes · nothing in Ready to re-match · ${dice.rescored} Dice posting(s) re-scored, no change`
                    : `${j.resumes} resumes · nothing in Ready to re-match`);
  setTimeout(() => say(''), 6000);
}
// The bar no longer carries a live count (a number ticking up while you work is exactly what made the old
// dashboard feel urgent). Kept as a no-op so the Queue's calls stay valid.
async function refreshBadge() { /* intentionally quiet */ }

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
  button.disabled = true; setLabel(button, 'Adding…');
  const r = await post(`/api/apply-anyway/${id}`);
  if (!r.ok) { button.disabled = false; setLabel(button, 'Apply Anyway'); rvAlert(r.error || 'Could not add this posting'); return; }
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

// ── Actions ─────────────────────────────────────────────────────────────────
// Buttons and fields name what they do as data (data-do on click, data-change on change), written by src/ui.js:
// data-do='["cardAction", "/api/skip/5", 5, "@el", "Skipped"]'. "@el" is the control itself, "@event" the event.
// Only the page functions listed here can be called, and nothing in the page is ever run as code, so the server can
// forbid inline script entirely.
const ACTIONS = new Set(['flip', 'stopRematch', 'stopQueued', 'refreshListings', 'syncResumes', 'testSend', 'applyAnyway', 'simple', 'copyText', 'openBoard', 'openDice',
  // Queue (queue.js)
  'toggleSelect', 'selectAllShown', 'bulk', 'saveTold', 'addToldLine', 'cardAction', 'holdAction', 'approveCard',
  // Settings and a recruiter's page (settings.js)
  'addLock', 'blrm', 'bladd', 'verify', 'saveCc', 'saveLane', 'rtold', 'rsave', 'rlock', 'blockAddr']);
function runAction(el, e, attr) {
  let call; try { call = JSON.parse(el.getAttribute(attr)); } catch { return; }
  const [name, ...args] = Array.isArray(call) ? call : [];
  const fn = ACTIONS.has(name) ? window[name] : null;
  if (typeof fn !== 'function') { console.error(`Runner: no action "${name}"`); return; }
  const r = fn(...args.map(a => (a === '@el' ? el : a === '@event' ? e : a)));
  if (r === false) e.preventDefault();
}
document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-do]') : null;
  if (el && !el.disabled) runAction(el, e, 'data-do');
});
document.addEventListener('change', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-change]') : null;
  if (el) runAction(el, e, 'data-change');
});
// Stop an approved email before it goes out (Queue's Queued list, or a waiting email on Sent): it leaves the send line
// and opens in Ready to edit. Approving it again puts it back in its old place in line.
async function stopQueued(id, btn) {
  if (btn) btn.disabled = true;
  let j; try { j = await post(`/api/stop/${id}`); } catch (e) { j = { ok: false, error: e.message }; }
  if (j.ok) { location.href = `/?open=${id}`; return; }
  rvAlert(j.error || 'Could not stop it');
  if (btn) btn.disabled = false;
}
// Copy a value (a recruiter's phone) and say so on the button for a moment.
async function copyText(b, text) {
  try { await navigator.clipboard.writeText(text); } catch { rvAlert('Could not copy. Select the number and copy it instead.'); return; }
  setLabel(b, 'Copied'); setTimeout(() => setLabel(b, 'Copy'), 1200);
}
// A page that is still working on something (Settings while Gmail is read) reloads itself after a pause.
for (const el of document.querySelectorAll('[data-reload-in]')) setTimeout(() => location.reload(), Number(el.dataset.reloadIn) || 4000);

// Single-key shortcuts (a, s, n, j, k…) can be turned off in Settings; ⌘K, ⌘↩, ⌘Z, Esc and the arrow keys always work.
const rvKeys = () => { try { return localStorage.getItem('rv-keys') !== 'off'; } catch { return true; } };

const typingIn = (el) => el instanceof Element && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) && el.type !== 'checkbox';

// ── Paste anywhere ──────────────────────────────────────────────────────────
// Paste a job description anywhere outside a text field (or press n in the Queue, or choose it in ⌘K): this screen
// shows the JD beside what Runner read from it — recruiter, role, location — and any duplicate, before anything is
// saved. Fix a field if it's wrong, then Create Draft (⌘↩). Duplicates never block: every option stays open.
const Paste = (() => {
  let dlg, jd, to, title, loc, dup, msg, create, timer = 0, ctl = null, lastDup = null;
  const edited = new Set();   // fields you typed in keep your value; the others follow the JD

  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'sheet';
    dlg.setAttribute('aria-labelledby', 'ps-title');
    dlg.innerHTML = `<header><h2 id="ps-title">New email from a job description</h2><span class="sub">Paste anywhere to open this · ⌘↩ adds it to Ready · Esc closes</span></header>
<div class="cols"><textarea id="ps-jd" placeholder="Paste the whole posting, including the recruiter’s signature and email" aria-label="Job description"></textarea>
<div class="parsed"><div class="sec">Read from the job description</div>
 <div class="fields">
  <label for="ps-to">Recruiter</label><input id="ps-to" type="email" placeholder="No email found: type it">
  <label for="ps-title-in">Role</label><input id="ps-title-in" type="text">
  <label for="ps-loc">Location</label><input id="ps-loc" type="text" placeholder="None">
 </div>
 <div class="dupwarn" id="ps-dup" role="alert" hidden><div class="dw-head"></div><div class="dw-detail"></div><div class="dw-btns"></div></div>
 <p class="hint">Rules that would skip an nvoids posting (W2-only, low match) show as warnings on the email instead, since you chose this job.</p>
</div></div>
<footer><span class="msg" id="ps-msg" role="status"></span><span class="sp"></span><button type="button" data-close>Cancel</button><button type="button" class="primary" id="ps-create">Add to Ready</button></footer>`;
    document.body.append(dlg);
    [jd, to, title, loc, dup, msg, create] = ['#ps-jd', '#ps-to', '#ps-title-in', '#ps-loc', '#ps-dup', '#ps-msg', '#ps-create'].map(s => dlg.querySelector(s));
    dlg.querySelector('[data-close]').onclick = () => rvClose(dlg);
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
    try { p = await (await fetch('/api/manual/preview', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'X-Runner': '1' }, body: JSON.stringify(fields()) })).json(); }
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
    mk('Add Anyway', 'primary', `Add it to Ready as a separate email (#${j.prior_id} stays as it is). You approve it before it goes out.`, () => submit('force'));
    if (j.replaceable) mk('Replace and Add', '', `Skip #${j.prior_id} and use this job description instead, matched against your current resumes`, async () => {
      if (await rvConfirm(`Skip #${j.prior_id} and use this job description instead? It goes to Ready for you to approve.`, { ok: 'Replace' })) submit('replace');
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
    // Remember the draft you were on, so finishing this one takes you back there instead of to its neighbour.
    const back = document.querySelector('#list .item.active:not(.gone)')?.dataset.id;
    location.href = `/?open=${j.app_id}${back ? `&back=${back}` : ''}`;
  }

  document.addEventListener('paste', (e) => {
    if (document.body.dataset.page === 'start') return;   // stopped: no dashboard to paste into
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
    ['New email from a job description', 'n', () => { dlg.close(); Paste.open(); }],   // straight from one sheet to the other
    ['Queue', 'g q', go('/')], ['Sent', 'g s', go('/sent')], ['Settings', 'g ,', go('/settings')],
    ['Log', '', go('/logs')], ['Postings read from nvoids', '', go('/scraped')], ['Sent_History.md', '', go('/history')],
    ['Refresh listings', '', () => { rvClose(dlg); refreshListings(document.querySelector('[data-scan]') || document.createElement('button')); }],
    [flag('sendPaused') && flag('watcherPaused') ? 'Start Runner' : 'Stop Runner', '', () => simple('/api/runner', { on: flag('sendPaused') && flag('watcherPaused') })],
    [flag('sendPaused') ? 'Resume sending' : 'Pause sending', '', () => simple('/api/pause-sending', { on: !flag('sendPaused') })],
    [flag('dryRun') ? 'Turn dry run off (really send)' : 'Turn dry run on (send nothing)', '', () => simple('/api/dry-run', { on: !flag('dryRun') })],
    [flag('watcherPaused') ? 'Resume the nvoids watcher' : 'Pause the nvoids watcher', '', () => simple('/api/pause-watcher', { on: !flag('watcherPaused') })],
    ['Send a test email to yourself…', '', () => { rvClose(dlg); testSend(document.createElement('button')); }],
    ['Sync resumes (re-read them and re-match everything in Ready)', '', () => { rvClose(dlg); syncResumes(document.querySelector('[data-sync]') || document.createElement('button')); }],
    ['Switch Light / Dark', '', () => { rvClose(dlg); window.rvFlipTheme?.(); }],
    ['Boards', 'g b', go('/boards')],
    ['Export sent emails (CSV)', '', go('/export/applications.csv')], ['Export postings (CSV)', '', go('/export/jobs.csv')], ['Export log (CSV)', '', go('/export/events.csv')],
  ];

  function build() {
    dlg = document.createElement('dialog');
    dlg.className = 'palette';
    dlg.setAttribute('aria-label', 'Search and commands');
    dlg.innerHTML = '<input type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" placeholder="Search emails, recruiters, phones, jobs… or type a command" aria-label="Command or search" autocomplete="off"><ul role="listbox" id="pal-list" aria-label="Commands"></ul>';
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
      const li = document.createElement('li'); li.dataset.i = i; li.id = `pal-${i}`; li.setAttribute('role', 'option');
      li.append(label);
      if (key) { const s = document.createElement('span'); s.className = 'sub'; s.textContent = key; li.append(s); }
      list.append(li);
    });
    paint();
  }
  function paint() {
    list.querySelectorAll('li').forEach((li, i) => {
      const on = i === active;
      li.classList.toggle('active', on); li.setAttribute('aria-selected', String(on));
      if (on) li.scrollIntoView({ block: 'nearest' });
    });
    if (items.length) input.setAttribute('aria-activedescendant', `pal-${active}`); else input.removeAttribute('aria-activedescendant');
  }
  function open(q = '') {
    if (!dlg) build();
    input.value = q; active = 0; render();
    dlg.showModal(); input.focus();
  }
  return { open };
})();

document.addEventListener('keydown', (e) => {
  if (document.body.dataset.page === 'start') return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); Palette.open(); return; }
  if (e.key === 'n' && rvKeys() && !e.metaKey && !e.ctrlKey && !e.altKey && !typingIn(e.target) && !document.querySelector('dialog[open]')) { e.preventDefault(); Paste.open(); }
});
document.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target.closest('[data-palette], [data-paste]') : null;
  if (!t) return;
  if (t.matches('[data-palette]')) Palette.open(); else Paste.open();
});

// A pending update offers itself once per browser session, on whichever page is opened first — not buried in
// Settings until you happen to look. Dismissing ("Later") or updating both count as having seen it; the same
// pending change won't ask again until the tab/browser is closed and reopened. A newer change (different note)
// asks again right away, since it's something you haven't been told about yet.
(() => {
  const note = document.body.dataset.update;
  if (!note || document.body.dataset.page === 'start') return;
  if (sessionStorage.getItem('rv-update-seen') === note) return;
  sessionStorage.setItem('rv-update-seen', note);
  simple('/api/update', {}, null, `An update is ready: ${note}. Update now? It restarts by itself in a few seconds.`);
})();

// Boards tab: a plain click asks the server to open the search in Firefox; ⌘/Ctrl/Shift/middle-click keep the
// browser's own behaviour. If the server can't open Firefox, say why and open it here instead.
function openBoard(e, i) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return true;
  if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return true;   // away from the Mac: open it right here
  const href = e.currentTarget.href;
  post('/api/open-board', { i }).then(j => { if (!j.ok) { rvAlert(j.error || 'Could not open Firefox'); window.open(href, '_blank', 'noopener'); } })
    .catch(() => window.open(href, '_blank', 'noopener'));
  return false;
}

// A Dice job from Apply on Dice: Firefox on the Mac, like the board searches.
function openDice(e, id) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return true;
  if (!/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return true;
  const href = e.currentTarget.href;
  post(`/api/dice/${id}/open`, {}).then(j => { if (!j.ok) { rvAlert(j.error || 'Could not open Firefox'); window.open(href, '_blank', 'noopener'); } })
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

// ── Motion ──────────────────────────────────────────────────────────────────
// One set of springs for the whole app. The curves live in runner.css (--spring, --spring-snappy, --spring-quick and
// their settle times) and are read from there, so CSS transitions and these script animations move alike. Everything
// below is the Web Animations API, which Safari, Chrome and Firefox run the same way: no browser gets its own path.
// With Reduce Motion on, nothing slides or grows; changes just happen.
const Motion = (() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const css = getComputedStyle(document.documentElement);
  const TOKENS = { smooth: ['--spring', '--spring-d'], snappy: ['--spring-snappy', '--snappy-d'], quick: ['--spring-quick', '--quick-d'] };
  const curve = (name) => {
    const [e, d] = TOKENS[name];
    return { easing: css.getPropertyValue(e).trim() || 'ease-out', duration: (parseFloat(css.getPropertyValue(d)) || 0.4) * 1000 };
  };
  const off = () => reduce.matches;
  const page = () => document.scrollingElement;

  // Text boxes grow with their text (CSS field-sizing isn't in every browser, so this does it for all of them).
  // The paste sheet's box is fixed-height and scrolls; boxes inside a closed fold are sized when it opens.
  function fit(t) {
    if (!(t instanceof HTMLTextAreaElement) || !t.isConnected || t.closest('.sheet') || !t.offsetParent) return;
    const m = page(), y = m?.scrollTop;
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight + t.offsetHeight - t.clientHeight}px`;
    if (m && m.scrollTop !== y) m.scrollTop = y;   // shrinking to auto for a moment must not move the page
  }
  const fitIn = (root) => { if (root instanceof Element) { if (root.tagName === 'TEXTAREA') fit(root); else root.querySelectorAll('textarea').forEach(fit); } };
  document.addEventListener('input', (e) => fit(e.target));
  document.addEventListener('toggle', (e) => fitIn(e.target), true);   // toggle doesn't bubble; capture sees it
  new MutationObserver((recs) => { for (const r of recs) for (const n of r.addedNodes) fitIn(n); }).observe(document.body, { childList: true, subtree: true });
  let rf = 0; addEventListener('resize', () => { cancelAnimationFrame(rf); rf = requestAnimationFrame(() => fitIn(document.body)); });
  fitIn(document.body);

  // Grow an element from the height it had (h0) to the height it has now, e.g. after its content loaded.
  function grow(el, h0) {
    fitIn(el);
    const h1 = el.getBoundingClientRect().height;
    if (off() || Math.abs(h1 - h0) < 1) return;
    el.style.overflow = 'hidden';
    const a = el.animate({ height: [`${h0}px`, `${h1}px`] }, curve('smooth'));
    a.onfinish = a.oncancel = () => { el.style.overflow = ''; };
  }
  // Fold an element away (height, its margins and opacity to nothing), then call done (usually: remove it).
  function collapse(el, done) {
    if (off()) { done(); return; }
    const cs = getComputedStyle(el), h = el.getBoundingClientRect().height;
    el.style.overflow = 'hidden'; el.style.pointerEvents = 'none';
    el.animate({
      height: [`${h}px`, '0px'], marginTop: [cs.marginTop, '0px'], marginBottom: [cs.marginBottom, '0px'],
      paddingBottom: [cs.paddingBottom, '0px'], opacity: [1, 0],
    }, { ...curve('smooth'), duration: 420, fill: 'forwards' }).onfinish = done;
  }
  // New content in place of old (the next email in the Queue): it settles in from just below.
  function enter(el) {
    if (off()) return;
    el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], curve('smooth'));
  }

  // Folding cards open and close with a spring in every browser. A click mid-way reverses from where it is.
  function fold(d, open) {
    const s = d.querySelector(':scope > summary');
    const h0 = d.getBoundingClientRect().height;   // read before cancelling, so a reversal starts where it is
    d._rvFold?.cancel(); d._rvFold = null;
    if (off() || !s) { d.classList.remove('closing'); d.open = open; return; }
    d.classList.toggle('closing', !open);
    if (open) { d.open = true; fitIn(d); }
    const h1 = open ? d.getBoundingClientRect().height : s.getBoundingClientRect().height;
    d.style.overflow = 'hidden';
    const a = d._rvFold = d.animate({ height: [`${h0}px`, `${h1}px`] }, { ...curve('smooth'), fill: 'forwards' });
    a.onfinish = () => {
      if (!open) d.open = false;
      d.classList.remove('closing'); d.style.overflow = ''; d._rvFold = null;
      a.cancel();   // same task as open=false, so no frame shows the full height again
    };
  }
  document.addEventListener('click', (e) => {
    const s = e.target instanceof Element ? e.target.closest('details.fold > summary, details.fold-sec > summary') : null;
    if (!s || e.defaultPrevented) return;
    e.preventDefault();
    const d = s.parentElement;
    fold(d, d.classList.contains('closing') || !d.open);
  });

  return { curve, fit, fitIn, grow, collapse, enter, fold };
})();

// Back (top-left on pages below a tab): when the link is the page you just came from, go back in history instead, so
// that page comes back as you left it (scroll, open sections, filters). Otherwise it's an ordinary link.
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[data-back]') : null;
  if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  try {
    const from = new URL(document.referrer), to = new URL(a.href);
    if (from.origin === location.origin && from.pathname + from.search === to.pathname + to.search && history.length > 1) { e.preventDefault(); history.back(); }
  } catch { /* no referrer: follow the link */ }
});

// New-job notifications (Settings → Notify me about new jobs): once a minute, while a Runner page is open but not in
// front, new drafts since the last one shown get one notification. Clicking it opens the Queue.
function rvNotifyOn() { try { return localStorage.getItem('rv-notify') === '1' && 'Notification' in window && Notification.permission === 'granted'; } catch { return false; } }
async function rvNotifyBaseline() {
  try { const r = await (await fetch('/api/fresh?after=0')).json(); localStorage.setItem('rv-notify-after', String(Math.max(0, ...(r.items || []).map(x => x.id)))); } catch { /* try next time */ }
}
setInterval(async () => {
  if (!rvNotifyOn() || !document.hidden || document.body.dataset.page === 'start') return;
  let after; try { after = Number(localStorage.getItem('rv-notify-after')); } catch { return; }
  if (!after) return rvNotifyBaseline();
  try {
    const r = await (await fetch(`/api/fresh?after=${after}`)).json();
    if (!r.ok || !r.items.length) return;
    localStorage.setItem('rv-notify-after', String(Math.max(after, ...r.items.map(x => x.id))));
    const first = r.items[r.items.length - 1];
    const n = new Notification(r.items.length === 1 ? 'New job ready' : `${r.items.length} new jobs ready`, { body: first.title + (r.items.length > 1 ? ` and ${r.items.length - 1} more` : ''), tag: 'runner-new', icon: '/static/icon-192.png' });
    n.onclick = () => { window.focus(); location.href = `/?open=${first.id}`; };
  } catch { /* offline or restarting: next minute */ }
}, 60_000);

