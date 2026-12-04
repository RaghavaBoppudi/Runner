import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './helpers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const { parseListing, parseJobDetail } = await load('scraper.js');

test('listing: reads jobs from the current layout and drops repeats', () => {
  const { jobs, kinds } = parseListing(fixture('listing-new.html'));
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs.map(j => j.id), [1001, 1002]);
  assert.equal(jobs[0].title, 'Senior AI/ML Engineer - Remote');
  assert.equal(jobs[0].location_listed, 'Remote, USA');
  assert.equal(jobs[0].uid, 'abc');
  assert.equal(kinds.new, 3);
});

test('listing: converts nvoids India time to UTC', () => {
  const { jobs } = parseListing(fixture('listing-new.html'));
  assert.equal(jobs[0].posted_at, '2026-12-03 10:15');
  assert.equal(jobs[0].posted_utc, '2026-12-03T04:45:00.000Z');
});

test('listing: still reads the old job_details.jsp layout', () => {
  const { jobs, kinds } = parseListing(fixture('listing-old.html'));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, 900);
  assert.equal(kinds.old, 1);
});

test('listing: a page with no job links gives no jobs (the health check then flags it)', () => {
  assert.equal(parseListing('<html><body><p>Under maintenance</p></body></html>').jobs.length, 0);
});

test('detail: recruiter email, name, company and the JD', () => {
  const d = parseJobDetail(fixture('detail.html'));
  assert.equal(d.recruiter_email, 'priya@acme-staffing.com');
  assert.equal(d.recruiter_name, 'Priya Sharma');
  assert.equal(d.company, 'Acme Staffing');
  assert.match(d.jd_text, /^We need an AI\/ML Engineer/);
  assert.match(d.jd_text, /LangChain, RAG/);
});

test('detail: no email found gives an empty email, not a crash', () => {
  assert.equal(parseJobDetail(fixture('detail-no-email.html')).recruiter_email, '');
});
