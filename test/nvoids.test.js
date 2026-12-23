import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './helpers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const { parseListing, parseJobDetail } = await load('sources/nvoids/parse.js');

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

test('detail: keeps the header above a "Job Description:" section (role, location, contract, skills)', () => {
  const d = parseJobDetail(fixture('detail-sections.html'));
  assert.match(d.jd_text, /^Hi\nI hope you are doing well\./);
  assert.match(d.jd_text, /Role: Machine Learning Lead\nLocation: Sunnyvale, CA\/ Austin TX- Onsite\nContract role/);
  assert.match(d.jd_text, /Technical Skills: Python, Machine Learning, Pytorch/);
  assert.match(d.jd_text, /Job Description:\nWe are looking for/);
  assert.equal(d.location_jd, 'Sunnyvale, CA/ Austin TX- Onsite');
  assert.equal(d.recruiter_email, 'maya@northwind-talent.com');
  assert.equal(d.recruiter_name, 'Maya Rao');
  assert.equal(d.company, 'northwindtalent');
});

test('detail: drops nvoids wrapping (links, From/Reply to, Keywords trailer, View All, post time)', () => {
  const { jd_text } = parseJobDetail(fixture('detail-sections.html'));
  assert.doesNotMatch(jd_text, /bit\.ly|nvoids|Reply to:|From:|Keywords:|View All|04:56 PM/);
  assert.match(jd_text, /Northwind Talent Inc\.\nwww\.northwind-talent\.com\nEmail: maya@northwind-talent\.com$/);
});

test('detail: a repost with a new id and time gives the same JD (so the duplicate check catches it)', () => {
  const html = fixture('detail-sections.html');
  const repost = html.replaceAll('3867715', '3999999').replace('04:56 PM 04-Dec-26', '09:12 AM 05-Dec-26');
  assert.equal(parseJobDetail(repost).jd_text, parseJobDetail(html).jd_text);
});

test('signature: an image caption after the sign-off is not the recruiter name', async () => {
  const { signatureName } = await load('text/posting.js');
  assert.equal(signatureName('Role: AI Engineer\n\nRegards,\nCompany Logo\nMaya Rao\nTalent Acquisition'), 'Maya Rao');
  assert.equal(signatureName('Thanks & Regards\nCompany Logo'), '');
});
