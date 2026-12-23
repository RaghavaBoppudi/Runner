import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './helpers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const { parseDiceSearch, parseDiceJob, htmlToText, isDiceJobUrl } = await load('sources/dice/parse.js');
const { diceSearchUrl } = await load('sources/dice/search.js');

test('search: reads the results list only, never Similar Jobs', () => {
  const { jobs, total, readable } = parseDiceSearch(fixture('dice-search.html'));
  assert.equal(readable, true);
  assert.equal(total, 2);
  assert.deepEqual(jobs.map(j => j.guid), ['467025a9-d9f3-4a25-988d-cab53c8af534', '228ec925-776a-42d2-a9c6-e12668aa4aa7']);
  assert.equal(jobs[0].url, 'https://www.dice.com/job-detail/467025a9-d9f3-4a25-988d-cab53c8af534');
});

test('search: title, company, place and Easy Apply from a card', () => {
  const [a, b] = parseDiceSearch(fixture('dice-search.html')).jobs;
  assert.equal(a.title, 'ML Engineer');
  assert.equal(a.company, 'Acme Staffing, Inc.');
  assert.equal(a.location_listed, 'Mountain View, California');
  assert.equal(a.easy_apply, true);
  // no detail link text: the title comes from the card link's label, without Dice's id
  assert.equal(b.title, 'AI/ML Architect(Only Local to NJ/NY)');
  assert.equal(b.location_listed, 'New York, New York');
  assert.equal(b.easy_apply, false);
});

test('search: "0 results found" is a readable empty page; a page with neither is not', () => {
  assert.deepEqual(parseDiceSearch('<html><body><p>0 results found</p></body></html>'), { jobs: [], total: 0, readable: true });
  assert.equal(parseDiceSearch('<html><body><p>Access denied</p></body></html>').readable, false);
});

test('job: reads the JobPosting, the recruiter email and the signature', () => {
  const d = parseDiceJob(fixture('dice-job-email.html'));
  assert.equal(d.title, 'Machine Learning Engineer');
  assert.equal(d.company, 'Acme Staffing, Inc.');
  assert.equal(d.recruiter_email, 'priya@acme-staffing.com');
  assert.equal(d.recruiter_name, 'Priya Sharma');
  assert.equal(d.posted_utc, '2026-12-03T15:40:45.000Z');
  assert.equal(d.location_jd, 'Mountain View CA (onsite)');
  assert.match(d.jd_text, /^- Python, PyTorch, LangChain$/m);
});

test('job: Dice’s own addresses are never the recruiter; remote jobs say Remote', () => {
  const d = parseDiceJob(fixture('dice-job-noemail.html'));
  assert.equal(d.recruiter_email, '');
  assert.equal(d.recruiter_name, '');
  assert.equal(d.location_place, 'Remote');
});

test('job: a page without a JobPosting gives null (the health check then flags it)', () => {
  assert.equal(parseDiceJob('<html><head><script type="application/ld+json">{"@type":"Organization"}</script></head></html>'), null);
  assert.equal(parseDiceJob('<html><head><script type="application/ld+json">not json</script></head></html>'), null);
});

test('htmlToText: paragraphs and bullets become lines; entities decode', () => {
  assert.equal(htmlToText('<p>A &amp; B</p><ul><li>one</li><li>two</li></ul>'), 'A & B\n- one\n- two');
});

test('urls: search pages and the only job links Runner will open', () => {
  assert.equal(diceSearchUrl('AI Engineer', 2), 'https://www.dice.com/jobs?q=AI+Engineer&countryCode=US&filters.postedDate=ONE&filters.employmentType=THIRD_PARTY&page=2');
  assert.equal(isDiceJobUrl('https://www.dice.com/job-detail/467025a9-d9f3-4a25-988d-cab53c8af534'), true);
  assert.equal(isDiceJobUrl('https://evil.example/job-detail/467025a9-d9f3-4a25-988d-cab53c8af534'), false);
});
