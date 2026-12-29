// Reads nvoids.com's HTML. Page in, fields out (no network), so a change on their site is one file to fix and test.
//
// Listing:  rows of <a href="j_details.jsp?id=<int>&uid=<hex>">title</a> | location | "06:03 AM 22-Oct-26"
// Job page: "<title> at <location>", "Email: <recruiter>", From:/Reply to: block, then "Job Description -" followed by
//           the JD. Emails are Cloudflare-obfuscated (data-cfemail / #hex), decoded below.
//
// Two site layouts are supported, so a revert doesn't break the bot:
//   NEW  listing links to j_details.jsp     OLD  listing links to job_details.jsp (any case)
// The job page itself is the same table in both: title row "<title> at <location>", an "Email:" row, the
// post (ending in "Keywords: …" + a job_details.jsp permalink), a "View All" job_email.jsp?email= link and
// the posted time. Some posts add "From:" / "Reply to:" blocks and a "Job Description -" heading; both
// shapes are read.
import * as cheerio from 'cheerio';
import { config } from '../../core/config.js';
import { EMAIL, EMAILS } from '../../text/patterns.js';
import { extractLocation, signatureName } from '../../text/posting.js';

// Both detail-page names, any case ("Job_details.jsp" too).
export const DETAIL_LINK = /(?:^|\/)(j|job)_details\.jsp\?/i;
const TIME_RE = /\d{1,2}:\d{2}\s*(?:AM|PM)\s+\d{1,2}-[A-Za-z]{3}-\d{2}/i;
// Addresses that belong to nvoids itself (footer, "contact us"), never a recruiter.
const SITE_EMAIL = /@(?:[a-z0-9-]+\.)*nvoids\.com$/i;

// Cloudflare email protection: first byte is the XOR key for the rest.
function decodeCfEmail(hex) {
  if (!hex || hex.length < 4) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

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
  const kinds = { old: 0, new: 0 };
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
function postBody(cells) {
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

  const ok = (e) => e && EMAIL.test(e) && !SITE_EMAIL.test(e);
  const emailCell = cells.find(c => /^\s*Email:/i.test(c)) ?? '';
  const replyTo = /Reply to:\s*([^\s]+@[^\s]+)/i.exec(all)?.[1];
  const recruiterEmail = ([replyTo, emailCell.match(EMAIL)?.[0], ...linkEmails, ...(all.match(EMAILS) ?? [])]
    .find(ok) ?? '').trim().toLowerCase();

  const fromBlock = /From:\s*([\s\S]*?)(?:Reply to:|Job Description)/i.exec(all)?.[1] ?? '';
  const fromLines = fromBlock.split('\n').map(l => l.trim().replace(/,$/, '')).filter(l => l && !EMAIL.test(l));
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
