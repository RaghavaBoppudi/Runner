// How well Submissions reads your RTRs, checked against the sheet you kept by hand.
//
//   npm run eval:submissions -- ~/Downloads/RTRs.csv      (Google Sheets: File → Download → CSV)
//
// Your sheet has gaps (RTRs you never logged), so it can't say what Runner missed, only whether Runner reads the RTRs
// you did log the same way you did. Rows are matched by email address (then role and date when one address has
// several). For each matched row it compares Role, the job's Location, Phone and whether the Status mentions the I-94,
// for the rules alone and for Claude (when it has read that RTR). Where they differ it prints both values: the sheet
// was typed from memory too, so a difference is something to look at, not proof Runner is wrong.
// Reads data/runner.db (or DATA_DIR); sends nothing anywhere.
import { readFileSync } from 'node:fs';
import { loadSettings } from '../src/core/settings.js';
import { submissionRows } from '../src/gmail/submissions/rows.js';
import { ROLE_NOT_NAMED } from '../src/gmail/submissions/rtr.js';

loadSettings();
const file = process.argv[2];
if (!file) { console.error('Usage: npm run eval:submissions -- <your sheet as .csv>'); process.exit(1); }

/** RFC 4180-ish CSV: quoted fields, "" inside quotes, CRLF or LF. */
function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim()));
}

const [head, ...body] = parseCsv(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const col = (...names) => head.findIndex((h) => names.some((n) => h.trim().toLowerCase() === n || h.trim().toLowerCase().startsWith(n)));
const C = { date: col('date'), email: col('email'), phone: col('phone'), role: col('role', 'position'), location: col('location'), status: col('rtr status', 'status') };
if (C.email < 0) { console.error(`No Email column in ${file}. Columns: ${head.join(', ')}`); process.exit(1); }
const sheet = body.map((r) => Object.fromEntries(Object.entries(C).map(([k, i]) => [k, i >= 0 ? String(r[i] ?? '').trim() : ''])))
  .filter((r) => r.email.includes('@')).map((r) => ({ ...r, email: r.email.toLowerCase() }));

const words = (s) => new Set(String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w.length > 1));
const overlap = (a, b) => {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
};
const STATES = /\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|remote)\b/gi;
const SAME = {
  role: (a, b) => overlap(a, b) >= 0.6,
  location: (a, b) => { const s = (v) => new Set((String(v).match(STATES) ?? []).map((x) => x.toUpperCase())); const x = s(a), y = s(b); return x.size && y.size ? [...x].some((v) => y.has(v)) : overlap(a, b) >= 0.5; },
  phone: (a, b) => String(a).replace(/\D/g, '').slice(-10) === String(b).replace(/\D/g, '').slice(-10),
  i94: (a, b) => /i-?94|travel/i.test(a) === /i-?94|travel/i.test(b),
};
const sheetDay = (d) => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(d); return m ? Date.UTC(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), m[1] - 1, m[2]) : NaN; };

const { rows } = submissionRows();
const used = new Set();
const pairs = [];
for (const s of sheet) {
  const mine = rows.filter((r) => r.sender === s.email && !used.has(r.id));
  if (!mine.length) { pairs.push({ s, r: null }); continue; }
  const score = (r) => overlap(s.role, r.role_shown) * 10 - Math.abs((sheetDay(s.date) - Date.parse(r.last_at.slice(0, 10))) / 86_400_000 || 0) / 30;
  const r = mine.sort((a, b) => score(b) - score(a))[0];
  used.add(r.id); pairs.push({ s, r });
}

const matched = pairs.filter((p) => p.r);
const tally = {};
const look = [];
for (const { s, r } of matched) {
  const ai = r.ai ? JSON.parse(r.ai) : null;
  const runner = {
    role: { rules: r.role_rules === ROLE_NOT_NAMED ? '' : r.role_rules, claude: ai?.role ?? null },
    location: { rules: r.role_location || r.job_location || '', claude: ai?.role_location ?? null },
    phone: { rules: r.phone ?? '', claude: null },
    i94: { rules: r.status ?? '', claude: ai ? (ai.i94 ? `i94 ${ai.i94}` : '') : null },
  };
  for (const [field, got] of Object.entries(runner)) {
    if (!s[field === 'i94' ? 'status' : field]) continue;          // you left it blank: nothing to compare
    const want = s[field === 'i94' ? 'status' : field];
    for (const who of ['rules', 'claude']) {
      if (got[who] === null) continue;
      const t = (tally[field] ??= { rules: [0, 0], claude: [0, 0] })[who];
      t[1]++;
      if (got[who] && SAME[field](want, got[who])) t[0]++;
      else if (who === 'rules' || !got.rules) look.push({ field, email: s.email, sheet: want, rules: got.rules, claude: got.claude });
    }
  }
}

const pct = ([a, n]) => (n ? `${a}/${n} (${Math.round((a / n) * 100)}%)` : '–');
console.log(`Your sheet: ${sheet.length} rows. Found in Gmail: ${matched.length}. Not found: ${sheet.length - matched.length}. RTRs Runner has that aren't in your sheet: ${rows.length - used.size} (not counted as errors).\n`);
console.log('Agrees with your sheet     Rules            Claude');
for (const [field, t] of Object.entries(tally)) console.log(`  ${field.padEnd(25)}${pct(t.rules).padEnd(17)}${pct(t.claude)}`);
if (look.length) {
  console.log('\nWorth a look (sheet | rules | Claude):');
  for (const l of look) console.log(`  ${l.field.padEnd(8)} ${l.email}\n           ${l.sheet || '(blank)'} | ${l.rules || '(nothing)'} | ${l.claude ?? '(not read)'}`);
}
const missing = pairs.filter((p) => !p.r);
if (missing.length) {
  console.log('\nIn your sheet, not found in Gmail (a different address, or not an RTR email):');
  for (const { s } of missing) console.log(`  ${s.date.padEnd(10)} ${s.email}  ${s.role}`);
}
