// nvoids.com scraper.
//
// Listing:  https://nvoids.com/index.jsp?p=N  (N=0 newest, ~100 rows/page)
//           rows: <a href="j_details.jsp?id=<int>&uid=<hex>">title</a> | location | "06:03 AM 22-Oct-26"
// Detail:   https://nvoids.com/j_details.jsp?id=..&uid=..
//           "<title> at <location>", "Email: <recruiter>", From:/Reply to: block, then
//           "Job Description -" followed by the JD. Emails are Cloudflare-obfuscated
//           (data-cfemail / #hex), decoded below.
//
// Job ids are increasing integers, so "new" = id greater than the highest id we've seen.
//
// Two site layouts are supported, so a revert doesn't break the bot:
//   NEW  listing links to j_details.jsp     OLD  listing links to job_details.jsp (any case)
// The job page itself is the same table in both: title row "<title> at <location>", an "Email:" row, the
// post (ending in "Keywords: …" + a job_details.jsp permalink), a "View All" job_email.jsp?email= link and
// the posted time. Some posts add "From:" / "Reply to:" blocks and a "Job Description -" heading; both
// shapes are read. A job page whose name no longer exists is retried under the other name. Which listing
// layout is live is remembered, and a switch is logged once (Logs tab).
import * as cheerio from 'cheerio';
import { config } from './config.js';
import { getState, setState, logEvent } from './db.js';

// Both detail-page names, any case ("Job_details.jsp" too).
const DETAIL_LINK = /(?:^|\/)(j|job)_details\.jsp\?/i;
const TIME_RE = /\d{1,2}:\d{2}\s*(?:AM|PM)\s+\d{1,2}-[A-Za-z]{3}-\d{2}/i;
// Addresses that belong to nvoids itself (footer, "contact us"), never a recruiter.
const SITE_EMAIL = /@(?:[a-z0-9-]+\.)*nvoids\.com$/i;

function noteLayout(kind) {
  if (getState('nvoids_layout', '') === kind) return;
  const before = getState('nvoids_layout', '');
  setState('nvoids_layout', kind);
  if (before) logEvent('warn', 'layout_change', null, `nvoids switched from the ${before} layout to the ${kind} layout (${kind === 'old' ? 'job_details.jsp' : 'j_details.jsp'}); the scraper handles both`);
}

// j_details.jsp ↔ job_details.jsp, for when a stored link points at the page name the site no longer uses.
function otherDetailUrl(url) {
  return DETAIL_LINK.test(url) ? url.replace(/(j|job)_details\.jsp/i, (_, p) => (p.toLowerCase() === 'j' ? 'job_details.jsp' : 'j_details.jsp')) : null;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function fetchText(url, attempt = 1) {
  const res = await fetch(url, {
    headers: { 'User-Agent': config.userAgent, 'Accept': 'text/html' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 3) throw new Error(`HTTP ${res.status} for ${url}`);
    await sleep(5_000 * attempt);
    return fetchText(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

// Cloudflare email protection: first byte is the XOR key for the rest.
function decodeCfEmail(hex) {
  if (!hex || hex.length < 4) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

// Turns every obfuscated email in the fragment back into plain text, in place.
function deobfuscate($) {
  $('[data-cfemail]').each((_, el) => { $(el).replaceWith(decodeCfEmail($(el).attr('data-cfemail'))); });
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const hex = ($(el).attr('href') ?? '').split('#')[1];
    $(el).replaceWith(decodeCfEmail(hex) || $(el).text());
  });
}

// "06:03 AM 22-Oct-26" is nvoids' own clock (India time, IST, no zone in the string).
// Returns { text: "2026-10-22 06:03" (IST), utc: ISO string } or nulls.
function parsePosted(s) {
  const m = /(\d{1,2}):(\d{2})\s*(AM|PM)\s+(\d{1,2})-([A-Za-z]{3})-(\d{2})/.exec(s ?? '');
  if (!m) return { text: null, utc: null };
  const months = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  let h = Number(m[1]) % 12; if (m[3] === 'PM') h += 12;
  const mon = months[m[5]] ?? 1, day = Number(m[4]), yr = 2000 + Number(m[6]), min = Number(m[2]);
  const pad = (n) => String(n).padStart(2, '0');
  const utcMs = Date.UTC(yr, mon - 1, day, h, min) - config.nvoidsUtcOffsetMinutes * 60_000;
  return { text: `${yr}-${pad(mon)}-${pad(day)} ${pad(h)}:${pad(min)}`, utc: new Date(utcMs).toISOString() };
}

// One listing page's HTML → its jobs, and which detail-page layout the links use. Pure (no network), for tests.
export function parseListing(html) {
  const $ = cheerio.load(html);
  const jobs = [];
  const seen = new Set();
  const isDetail = (_, a) => DETAIL_LINK.test($(a).attr('href') ?? '');
  let kinds = { old: 0, new: 0 };
  // Only rows that directly hold the link — the page nests tables, so outer rows would repeat every job.
  $('tr').filter((_, tr) => $(tr).children('td').find('a').filter(isDetail).length && !$(tr).find('tr').length).each((_, tr) => {
    const a = $(tr).find('a').filter(isDetail).first();
    const href = a.attr('href');
    kinds[DETAIL_LINK.exec(href)[1].toLowerCase() === 'j' ? 'new' : 'old']++;
    const url = new URL(href, config.baseUrl + '/');
    const id = Number(url.searchParams.get('id'));
    if (!id || seen.has(id)) return;
    seen.add(id);
    const tds = $(tr).find('td').toArray().map(td => $(td).text().replace(/\s+/g, ' ').trim());
    // The time is usually the 3rd column; look in every column after the title in case the order changes.
    const rawTime = tds.slice(1).find(t => TIME_RE.test(t))?.match(TIME_RE)[0] ?? tds[2] ?? '';
    const posted = parsePosted(rawTime);
    jobs.push({
      id,
      uid: url.searchParams.get('uid') ?? '',
      url: url.toString(),
      title: a.text().replace(/\s+/g, ' ').trim(),
      location_listed: (tds[1] && !TIME_RE.test(tds[1]) ? tds[1] : ''),
      posted_raw: rawTime,
      posted_at: posted.text,
      posted_utc: posted.utc,
    });
  });
  return { jobs, kinds };
}

// Source health: when nvoids answers but Runner can't read it (no job links on a full page, or detail pages with no
// recruiter email), the dashboard says so instead of going quiet. Cleared as soon as reading works again.
export const SOURCE_PROBLEM = 'source_problem';
function sourceProblem(msg) {
  if (getState(SOURCE_PROBLEM, '') === msg) return;
  setState(SOURCE_PROBLEM, msg);
  if (msg) logEvent('error', 'source_problem', null, msg);
  else logEvent('info', 'source_ok', null, 'nvoids reads normally again');
}

export async function fetchListingPage(page = 0) {
  const html = await fetchText(`${config.baseUrl}/index.jsp?p=${page}`);
  const { jobs, kinds } = parseListing(html);
  if (jobs.length) { noteLayout(kinds.old > kinds.new ? 'old' : 'new'); if (getState(SOURCE_PROBLEM, '').startsWith('nvoids changed its listing')) sourceProblem(''); }
  else if (html.length > 2000) {
    logEvent('warn', 'layout_unknown', null, `nvoids listing page ${page} loaded but no job links were found (neither j_details.jsp nor job_details.jsp). The site layout may have changed.`);
    if (page === 0) sourceProblem('nvoids changed its listing page: Runner can’t find any jobs on it. Check for a Runner update in Settings.');
  }
  return jobs;
}

// Detail pages: if the last 10 in a row had no recruiter email, the detail layout has probably changed.
let noEmailStreak = 0;
export function noteDetail(parsed) {
  if (parsed.recruiter_email) {
    noEmailStreak = 0;
    if (getState(SOURCE_PROBLEM, '').startsWith('nvoids changed its job pages')) sourceProblem('');
  } else if (++noEmailStreak >= 10) sourceProblem('nvoids changed its job pages: the last 10 had no recruiter email Runner could read. Check for a Runner update in Settings.');
}


// Fetches a job page. If the link's page name is gone (the site switched layouts since it was listed),
// tries the other name once.
export async function fetchJobDetail(url) {
  let html;
  try { html = await fetchText(url); }
  catch (e) {
    const alt = otherDetailUrl(url);
    if (!alt || !/HTTP (404|410|500)/.test(e.message)) throw e;
    html = await fetchText(alt);
  }
  const parsed = parseJobDetail(html);
  noteDetail(parsed);
  return parsed;
}

// The job page's table is: "<title> at <location>", "Email: …", the post, "<email> View All", the posted time.
// Only the post is the JD. nvoids wraps it in its own header (short link, permalink, From:/Reply to:) and
// trailer ("Keywords: …", title, email, links); both are cut so the JD is exactly what the recruiter wrote,
// starting at its first line (Role / Location / Contract …). Headings inside the post, such as a
// "Job Description:" section, are kept as written.
const URL_LINE = /^(?:https?:\/\/|www\.)\S+$/i;
const TIME_ONLY = new RegExp(`^\\s*${TIME_RE.source}\\s*$`, 'i');
function isChromeCell(c, i) {
  const t = c.replace(/\s+/g, ' ').trim();
  if (!t) return true;
  if (/^Email:\s*\S+@\S+$/i.test(t)) return true;                     // "Email: recruiter@…"
  if (/^\S+@\S+\s*View All$/i.test(t) || /^View All$/i.test(t)) return true; // poster link row
  if (TIME_ONLY.test(t)) return true;                                    // "04:56 PM 04-Dec-26"
  if (i === 0 && / at /.test(t) && t.length < 200 && !/\n/.test(c.trim())) return true; // title row
  return false;
}
export function postBody(cells) {
  const lines = cells.filter((c, i) => !isChromeCell(c, i)).join('\n')
    .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim());

  // Header: everything up to "Reply to:" (or the From: block's end) when it opens the post.
  let start = 0;
  const head = lines.slice(0, 30);
  const reply = head.findIndex(l => /^Reply to:/i.test(l));
  const from = head.findIndex(l => /^From:/i.test(l));
  if (reply >= 0) start = reply + 1;
  else if (from >= 0) {
    // From:, then name/company/email lines up to the first blank line after some content.
    let i = from + 1, seen = false;
    while (i < lines.length && !(seen && !lines[i])) { if (lines[i]) seen = true; i++; }
    start = i;
  }
  while (start < lines.length && (!lines[start] || URL_LINE.test(lines[start]))) start++;
  // A page-level "Job Description -" heading right at the top: drop the heading, keep any text on its line.
  if (start < lines.length && /^Job Description\s*[-:–]/i.test(lines[start])) {
    const rest = lines[start].replace(/^Job Description\s*[-:–]\s*/i, '');
    if (rest) lines[start] = rest; else start++;
  }

  // Trailer: nvoids appends "Keywords: …" then the title, email and links. Cut from the last one.
  let end = lines.length;
  for (let i = lines.length - 1; i > start; i--) if (/^Keywords:/i.test(lines[i])) { end = i; break; }
  while (end > start && (!lines[end - 1] || URL_LINE.test(lines[end - 1]))) end--;

  return lines.slice(start, end).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Re-reads an old posting for the JD backfill. Unlike fetchJobDetail it doesn't feed the "nvoids changed its
// job pages" alarm, since old posts are often taken down. Gone → null.
export async function rereadJobDetail(url) {
  let html;
  try { html = await fetchText(url); }
  catch (e) {
    if (!/HTTP (404|410)/.test(e.message)) {
      const alt = otherDetailUrl(url);
      if (!alt) throw e;
      try { html = await fetchText(alt); } catch (e2) { if (/HTTP (404|410)/.test(e2.message)) return null; throw e2; }
    } else return null;
  }
  const d = parseJobDetail(html);
  return d.jd_text && d.jd_text.length >= 40 ? d : null;
}

export function parseJobDetail(html) {
  const $ = cheerio.load(html);
  // "View All" links carry the poster's address in plain text (old layout): read them before decoding.
  const linkEmails = $('a[href*="job_email.jsp?email="]').toArray().map(a => decodeURIComponent(($(a).attr('href') ?? '').split('email=')[1] ?? '').trim());
  deobfuscate($);
  const scope = $('#outer table').length ? $('#outer table') : $('table').length ? $('table') : $('body');
  const cells = scope.find('td').toArray().map(td => {
    $(td).find('br').replaceWith('\n');
    return $(td).text().replace(/\u00a0/g, ' ');
  });
  const all = cells.join('\n');

  const ok = (e) => e && EMAIL_RE.test(e) && !SITE_EMAIL.test(e);
  const emailCell = cells.find(c => /^\s*Email:/i.test(c)) ?? '';
  const replyTo = /Reply to:\s*([^\s]+@[^\s]+)/i.exec(all)?.[1];
  const recruiterEmail = ([replyTo, emailCell.match(EMAIL_RE)?.[0], ...linkEmails, ...(all.match(new RegExp(EMAIL_RE.source, 'gi')) ?? [])]
    .find(ok) ?? '').trim().toLowerCase();

  const fromBlock = /From:\s*([\s\S]*?)(?:Reply to:|Job Description)/i.exec(all)?.[1] ?? '';
  const fromLines = fromBlock.split('\n').map(l => l.trim().replace(/,$/, '')).filter(l => l && !EMAIL_RE.test(l));
  const jd = postBody(cells);
  // "From:" often carries only a handle ("maya"); the signature has the full name ("Maya Rao").
  const signed = signatureName(jd);
  const fromName = fromLines[0] ?? '';
  const name = signed && fromName && signed.toLowerCase().startsWith(fromName.toLowerCase()) ? signed : (fromName || signed);

  return {
    recruiter_email: recruiterEmail,
    recruiter_name: name,
    company: fromLines[1] ?? '',
    jd_text: jd,
    location_jd: extractLocation(jd),
  };
}

// Posts without a "From:" block are signed at the bottom: "Thanks & Regards\nMaya Rao\nTechnical Recruiter".
const NOT_A_NAME = /\b(?:company|logo|profile|photo|picture|image|icon|banner|linkedin|signature|verified|premium|view|follow)\b/i;
export function signatureName(jd) {
  const lines = jd.split('\n').map(l => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^(?:thanks?(?:\s*(?:&|and)\s*regards?)?|(?:best|warm|kind)\s+regards|regards|thank\s+you|sincerely)\s*[,.!:-]*$/i.test(lines[i])) continue;
    // The name is the first name-shaped line after the sign-off. Pasted posts carry image captions there ("Company
    // Logo", "Profile Photo"), so lines with those words are passed over, up to three lines down.
    const next = lines.slice(i + 1).filter(Boolean).slice(0, 3).find(l => !NOT_A_NAME.test(l)) ?? '';
    if (/^[A-Z][a-z'-]+(?:\s+[A-Z][a-z'-]+){0,2}$/.test(next)) return next;
  }
  return '';
}

// nvoids' own location column is often wrong ("Rockville, Utah" for Rockville MD), so we also
// pull a location from the JD text and log both.
export function extractLocation(jd) {
  const labelled = /(?:^|\n)\s*(?:Location|Job Location|Work Location)\s*[:\-–]\s*([^\n]{2,80})/i.exec(jd)?.[1];
  if (labelled) return labelled.trim();
  const cityState = /(?:^|\n)\s*([A-Z][A-Za-z .'-]{2,30},\s*(?:[A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?))\s*(?:\(|\n|$)/.exec(jd.slice(0, 600))?.[1];
  if (cityState) return cityState.trim();
  if (/\b(100%\s*)?remote\b/i.test(jd.slice(0, 800))) return 'Remote';
  return '';
}

// Returns listing rows with id > sinceId, newest first. Walks back extra pages only when everything on
// the current page is new (i.e. after downtime), stopping itself once it reaches already-seen ids (the
// normal case) or posts older than maxListingAgeHours (they'd be skipped as stale anyway, so reading
// further back buys nothing). maxCatchupPages is just the hard ceiling on that walk-back, so a very long
// sleep can't turn one check into an unbounded crawl.
export async function fetchNewListings(sinceId) {
  const fresh = [];
  const ageCutoff = Date.now() - config.maxListingAgeHours * 3_600_000;
  for (let p = 0; p < config.maxCatchupPages; p++) {
    const rows = await fetchListingPage(p);
    if (!rows.length) break;
    const newer = rows.filter(r => r.id > sinceId);
    fresh.push(...newer);
    if (newer.length < rows.length || sinceId === 0) break; // reached known ground (or first run: one page only)
    const oldest = rows[rows.length - 1];
    if (oldest?.posted_utc && Date.parse(oldest.posted_utc) < ageCutoff) break; // the rest would be stale anyway
    await sleep(2_000);
  }
  return fresh;
}

// ── Recruiter phone ─────────────────────────────────────────────────────────
// nvoids has no phone field: the number sits in the recruiter's signature ("Desk: 2125550123 EXT - 1023",
// "Phone: | +1 (312) 555-0147 Ext. 101", "D: (415) 555-0162", "O 646.555.0188"). Picks one US number:
// labelled ones (Phone/Desk/Direct/Tel/Mobile/…) and ones near the recruiter's email first; never a fax.
// Returns "(212) 555-0123 ext. 1023", or '' when there is none.
const PHONE_RE = /(?<![A-Za-z0-9_.@\/=&-])(?:\+?\s*1[\s.\-|]*)?\(?\s*([2-9]\d{2})\s*\)?[\s.\-|]*(\d{3})[\s.\-|]*(\d{4})(?![\dA-Za-z_])(?:[\s|]*(?:ext\.?|extn|x|#|\*)[\s.:\-|]*(\d{1,5}))?/gi;
export function extractPhone(text, email = '') {
  // links, file names and long ids are blanked out (same length, so positions still line up)
  const t = String(text ?? '').replace(/\r/g, '').replace(/\b(?:https?:\/\/|www\.)\S+|\S+\.(?:jpe?g|png|gif|pdf|docx?)\b|\b\w*[A-Za-z]\w*\d{6,}\w*\b|\b\d{11,}\b/gi, m => ' '.repeat(m.length));
  const at = email ? t.toLowerCase().indexOf(String(email).toLowerCase()) : -1;
  let best = null;
  for (const m of t.matchAll(PHONE_RE)) {
    const before = t.slice(Math.max(0, m.index - 28), m.index).toLowerCase();
    if (/(?:fax|\bf)\s*(?:no\.?|#)?\s*[:.\-]?\s*[|\s]*(?:\+?\s*1)?\s*[|\s]*$/.test(before)) continue;                       // "Fax: 631-…", "f:(704)…"
    if (/\+\s*9\s*1[\s\-|]*$/.test(t.slice(Math.max(0, m.index - 5), m.index))) continue;   // +91 (India) mobile
    if (/(?:zip|suite|ste\.?|#)\s*$/.test(before) && !m[4]) continue;
    let score = 0;
    if (/(?:phone|ph|desk|direct|tel|telephone|mobile|mob|cell|contact|work|call|reach|whatsapp|number|\bd|\bp|\bm|\bc|\bo|\bv)\s*(?:no\.?|num|#)?\s*[:.\-]?\s*[|\s]*(?:\+?\s*1)?\s*[|\s]*$/.test(before)) score += 3;
    if (/desk|direct/.test(before)) score += 1;
    if (at >= 0 && Math.abs(m.index - at) < 400) score += 2;
    score += m.index / Math.max(1, t.length);                                       // signatures sit at the end
    if (!best || score > best.score) best = { score, m };
  }
  if (!best) return '';
  const [, a, b, c, ext] = best.m;
  return `(${a}) ${b}-${c}${ext ? ` ext. ${ext}` : ''}`;
}
