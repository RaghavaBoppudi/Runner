// Reads Dice's HTML. Page in, fields out (no network), so a change on their site is one file to fix and test.
//
// Search:  server-rendered: each result is <div data-testid="job-card" data-job-guid="<uuid>">, 30 to a page, inside the
//          FIRST list labelled "Job search results" (a second list with that label is "Similar Jobs": never read it).
//          "57 results" sits in a <p> above the list; a search with nothing in it says "0 results found" and has no list.
// Job:     a schema.org JobPosting in <script type="application/ld+json">: title, description (HTML), datePosted,
//          hiringOrganization, jobLocation, employmentType. Some recruiters put their email in the description.
import * as cheerio from 'cheerio';
import { EMAILS, NOT_RECRUITER } from '../../text/patterns.js';
import { extractLocation, signatureName } from '../../text/posting.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const diceJobUrl = (guid) => `https://www.dice.com/job-detail/${guid}`;
export const isDiceJobUrl = (url) => /^https:\/\/www\.dice\.com\/job-detail\/[0-9a-f-]{36}$/i.test(String(url ?? ''));

const clean = (s) => String(s ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

// One search page → { jobs: [{ guid, url, title, company, location_listed, easy_apply }], total, readable }.
// readable is false when the page loaded but has neither results nor Dice's "0 results found": the layout changed.
export function parseDiceSearch(html) {
  const $ = cheerio.load(html);
  const text = clean($('body').text());
  const noResults = /\b0 results found\b/i.test(text);
  const totalText = $('p').toArray().map(p => clean($(p).text())).find(t => /^[\d,]+ results?\b/i.test(t)) ?? '';
  const total = totalText ? Number(totalText.match(/^[\d,]+/)[0].replace(/,/g, '')) : 0;
  const list = $('[aria-label="Job search results"]').first();
  const jobs = [];
  const seen = new Set();
  list.find('[data-testid="job-card"]').each((_, el) => {
    const card = $(el);
    const guid = String(card.attr('data-job-guid') ?? '').toLowerCase();
    if (!GUID.test(guid) || seen.has(guid)) return;
    seen.add(guid);
    const title = clean(card.find('[data-testid="job-search-job-detail-link"]').first().text())
      || clean(card.find('a[href^="/job-detail/"]').first().attr('aria-label')).replace(/^View Details for\s+/i, '').replace(/\s*\([0-9a-f]{32}\)$/i, '');
    const company = clean(card.find('[data-testid="job-card-company-name"]').first().text());
    // "Mountain View, California • Today" / "Hybrid in New York, New York • Today" / "Remote • Today"
    const placeLine = card.find('p').toArray().map(p => clean($(p).text())).find(t => t.includes('•')) ?? '';
    const location = clean(placeLine.split('•')[0]).replace(/^(?:hybrid|on-?site)\s+in\s+/i, '');
    const easy = card.find('p').toArray().some(p => /^easy apply$/i.test(clean($(p).text())));
    jobs.push({ guid, url: diceJobUrl(guid), title, company, location_listed: location, easy_apply: easy });
  });
  return { jobs, total: total || jobs.length, readable: list.length > 0 || noResults };
}

// Description HTML → plain text with line breaks where the paragraphs and bullets were.
export function htmlToText(html) {
  const $ = cheerio.load(`<div id="d">${html ?? ''}</div>`);
  $('br').replaceWith('\n');
  $('li').each((_, li) => { $(li).prepend('- '); $(li).append('\n'); });
  $('p, div, h1, h2, h3, h4, h5, h6, tr, ul, ol').each((_, el) => { $(el).append('\n'); });
  return $('#d').text().replace(/ /g, ' ').replace(/[ \t]+/g, ' ').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A job page → { title, company, jd_text, location_jd, posted_utc, recruiter_email, recruiter_name, employment } or null
// when the page has no JobPosting.
export function parseDiceJob(html) {
  const $ = cheerio.load(html);
  let post = null;
  $('script[type="application/ld+json"]').each((_, s) => {
    if (post) return;
    try {
      const data = JSON.parse($(s).text());
      post = [data, ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])].flat().find(d => d?.['@type'] === 'JobPosting') ?? null;
    } catch { /* not JSON */ }
  });
  if (!post) return null;
  const jd = htmlToText(post.description);
  const addr = [post.jobLocation].flat().filter(Boolean)[0]?.address ?? {};
  const place = [addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ');
  const remote = /telecommute/i.test(String(post.jobLocationType ?? ''));
  const email = (jd.match(EMAILS) ?? []).map(e => e.replace(/\.$/, '').toLowerCase()).find(e => !NOT_RECRUITER.test(e)) ?? '';
  const posted = Date.parse(post.datePosted ?? '');
  return {
    title: clean(post.title),
    company: clean(post.hiringOrganization?.name),
    jd_text: jd,
    location_jd: extractLocation(jd) || (remote ? 'Remote' : place),
    location_place: remote ? 'Remote' : place,
    posted_utc: Number.isFinite(posted) ? new Date(posted).toISOString() : null,
    recruiter_email: email,
    recruiter_name: email ? signatureName(jd) : '',
    employment: clean(post.employmentType),
  };
}
