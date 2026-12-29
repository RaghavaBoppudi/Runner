// Reading where you live from an email you wrote: a sentence ("I'm based in Dallas, TX") or a filled-in form
// (a skill matrix, candidate details); failing those, a bare answer to their question (answer.js). Text in, place out: no Gmail and no database here.
import { findCityState } from '../../text/place.js';
import { htmlToText } from '../client.js';
import { ownHtml, ownText } from '../messages.js';
import { findAnswer } from './answer.js';

const LEAD = String.raw`(?:\b(?:i\s*am|i'?m|i’m|am)\s+)?(?:currently\s+|presently\s+|now\s+)?(?:based\s+(?:in|out\s+of|at)|located\s+(?:in|at)|living\s+in|residing\s+in|staying\s+in|reside\s+in|i\s+(?:currently\s+)?(?:live|stay|reside)\s+in|my\s+(?:current\s+)?location\s+is|current(?:ly)?\s+location\s*[:\-–]|i'?m\s+in|i’m\s+in|i\s+am\s+in|(?:i\s*am|i'?m|i’m)\s+(?:currently|presently|now)\s+(?:in|at))\s+`;
const LEAD_RE = new RegExp(LEAD, 'gi');
const NOT_PLACE = /^(?:the|a|an|my|your|this|that|touch|town|contact|need|search|process|between|good|position|interview|office|us|usa|united|states|india|remote|hybrid|onsite|it|ai|ml|data|tech|need|middle|talks?|discussion|loop|charge|line|time|today|tomorrow)$/i;

// The place in one of your own sentences, or ''. "I'm based in Dallas, TX" → "Dallas, TX"; "I live in Austin." → "Austin".
function placeIn(sentence) {
  for (const m of String(sentence).matchAll(LEAD_RE)) {
    if (/\b(?:we|they|he|she|it|client|company|office|team|role|position|job)\s+(?:are|is|was|were)\s*$/i.test(sentence.slice(Math.max(0, m.index - 25), m.index))) continue;   // about someone else
    const after = sentence.slice(m.index + m[0].length, m.index + m[0].length + 60).replace(/\s+/g, ' ').replace(/^the\s+(?=[A-Z])/, '');
    const cs = findCityState(after.replace(/^([^.!?\n;]*).*$/, '$1'), true);
    if (cs && after.toLowerCase().startsWith(cs.split(',')[0].toLowerCase())) return cs;
    const words = [];
    for (const w of after.split(' ')) {
      const clean = w.replace(/[^A-Za-z.'-]/g, '').replace(/\.$/, '');
      if (!/^[A-Z][a-z]/.test(clean) || NOT_PLACE.test(clean) || words.length >= 3) break;
      words.push(clean);
      if (/[,.;!?)]$/.test(w)) break;
    }
    if (words.length) return words.join(' ');
  }
  return '';
}

// ── Reading a filled-in form (skill matrix, candidate details) ──────────────
// Labels that mean "where you live", best first. Rank 3 ("Location:" alone) only counts when nothing better is there,
// since a form can also carry the job's location. Never: Relocation, Location Preference, Job/Work/Client location.
const LABELS = [
  [1, /^(?:candidate'?s?\s+|consultant'?s?\s+|your\s+)?(?:current|present)\s+(?:location|city|residence|residential\s+location|residing\s+(?:city|location)|address|city\s*(?:[,&/]|and)\s*state)(?:\s*\([^)]*\))?(?:\s+(?:with|&|and|\/)\s*zip(?:\s*code)?)?$/i],
  [1, /^(?:candidate'?s?|consultant'?s?)\s+(?:current\s+)?(?:location|city)(?:\s*\([^)]*\))?$/i],
  [1, /^(?:residing|residential)\s+(?:city|location|in)(?:\s*\([^)]*\))?$/i],
  [1, /^location\s*\(\s*city[^)]*\)$/i],
  [2, /^(?:dl|driver'?s?\s+licen[cs]e)\s+(?:location|state|city)$/i],
  [2, /^city\s*(?:[,&/]|and)\s*state$/i],
  [3, /^location$/i],
];
// Other form labels: a header row's neighbour cell is a label, not an answer.
const FORM_WORD = /^(?:visa|name|full|candidate|email|e-mail|phone|mobile|contact|rate|pay|experience|exp|years?|total|skills?|linkedin|relocation|relocate|availability|available|work|authorization|status|dob|date|ssn|education|degree|employer|notice|interview|comments?|remarks?|state|city|country|zip|location|current|present)$/i;
const BAD_VALUE = /^(?:yes|no|y|n|n\/?a|na|nil|none|open|any|anywhere|flexible|remote|tbd|tbc|will\s+share|-+|\?+|\.+)\b/i;
const labelRank = (label) => {
  const l = String(label).replace(/[*_•]+/g, '').replace(/\s+/g, ' ').replace(/\s*[:\-–|]+\s*$/, '').replace(/^\s*(?:\d+\s*[.)]|[a-z]\s*[.)])\s*/i, '').trim();
  return LABELS.find(([, re]) => re.test(l))?.[0] ?? 0;
};
// "Dallas, TX", "Dallas, Texas", "Dallas TX", "Jersey City" → a place; "Yes", "Open to relocate", "" → ''.
function placeValue(v) {
  const t = String(v ?? '').replace(/[*_]+/g, '').replace(/\s+/g, ' ').replace(/^(?:with\s+)?zip\s*(?:code)?\s*[:\-–]?\s*/i, '').trim();
  if (!t || t.length > 60 || BAD_VALUE.test(t)) return '';
  const cs = findCityState(t, true);
  if (cs) return cs;
  const m = /^([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2})\s*(?:[,(]|$)/.exec(t);
  // "Re-Location (Yes / No)" is the form's next question, not the answer to "Current Location:" left blank above it.
  return m && !/\bre-?\s?locat/i.test(m[1]) && !NOT_PLACE.test(m[1].split(' ')[0]) && !m[1].split(' ').some(w => FORM_WORD.test(w)) ? m[1] : '';
}
// "Current Location: Dallas, TX", "Current Location – Dallas, TX", "Current Location<tab>Dallas", or the value on the
// next line. Returns [{ place, quote, rank }].
function labelHits(text) {
  const lines = String(text).split('\n').map(l => l.trim());
  const out = [];
  lines.forEach((line, i) => {
    let m = /^(.{3,60}?)(?:\s*[:\-–|\t]+\s*|\s{2,})(.*)$/.exec(line) ?? (labelRank(line) ? [line, line, ''] : null);
    if (!m || !labelRank(m[1])) {   // "Current Location Dallas, TX": a table as Gmail writes it in plain text, no colon
      const words = line.split(' ');
      for (let k = 2; k <= Math.min(5, words.length - 1); k++) {
        const label = words.slice(0, k).join(' '), rest = words.slice(k).join(' ');
        if (labelRank(label) && labelRank(label) < 3 && findCityState(rest, true)) { m = [line, label, rest]; break; }
      }
    }
    if (!m) return;
    const rank = labelRank(m[1]);
    if (!rank) return;
    let value = m[2], shown = line;
    if (!value.trim()) {   // value on the next non-empty line, unless that line is another label
      const next = lines.slice(i + 1).find(Boolean) ?? '';
      if (/^[^:]{2,40}:/.test(next) && !findCityState(next, true)) return;
      value = next; shown = `${line} ${next}`;
    }
    const place = placeValue(value);
    if (place) out.push({ place, quote: shown.replace(/\s+/g, ' ').slice(0, 160), rank });
  });
  return out;
}

// Tables in the HTML part: rows like [Current Location | Dallas, TX], and grids with a header row
// [Name | Current Location | Visa] over a row of answers, including separate City and State columns.
const cellText = (h) => htmlToText(h).replace(/\s+/g, ' ').trim();
function tableHits(html) {
  const out = [];
  for (const [table] of String(html).matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(([r]) => [...r.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => cellText(c[1])));
    rows.forEach((cells, r) => {
      cells.forEach((cell, c) => {
        const rank = labelRank(cell);
        if (rank && cells[c + 1] !== undefined) {   // label | value
          const place = placeValue(cells[c + 1]);
          if (place) out.push({ place, quote: `${cell}: ${cells[c + 1]}`, rank });
        }
        if (rank && rows[r + 1]?.length === cells.length) {   // header over answers
          const place = placeValue(rows[r + 1][c]);
          if (place) out.push({ place, quote: `${cell}: ${rows[r + 1][c]}`, rank });
        }
      });
      const ci = cells.findIndex(x => /^city$/i.test(x)), si = cells.findIndex(x => /^state$/i.test(x));
      const ans = rows[r + 1];
      if (ci >= 0 && si >= 0 && ans?.length === cells.length && ans[ci] && ans[si]) {
        const place = placeValue(`${ans[ci]}, ${ans[si]}`);
        if (place) out.push({ place, quote: `City: ${ans[ci]}, State: ${ans[si]}`, rank: 2 });
      }
    });
  }
  return out;
}

// The best "where you live" in one email you wrote. body: { plain, html } (either may be empty), or a plain string.
// A filled-in form or "I'm based in…" sentence (rank 1) beats DL Location / City+State (2), which beats a bare
// "Location:" (3). Within a rank, the first one in the email.
export function findStatement(body) {
  const { plain = '', html = '' } = typeof body === 'string' ? { plain: body } : body;
  const own = ownText(plain || htmlToText(ownHtml(html)));
  const hits = [...tableHits(ownHtml(html)), ...labelHits(own), ...labelHits(ownText(htmlToText(ownHtml(html))))];
  for (const s of own.split(/(?<=[.!?])\s+|\n+/)) {
    const place = placeIn(s);
    if (place) { hits.push({ place, quote: s.trim().slice(0, 240), rank: 1 }); break; }
  }
  hits.sort((a, b) => a.rank - b.rank);
  return hits[0] ? { place: hits[0].place, quote: hits[0].quote } : findAnswer(plain);
}
