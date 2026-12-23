import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, resumeFolder } from './helpers.js';

resumeFolder('ML Engineer.docx');
const { db } = await load('core/db.js');
const { cleanPhone, setTypedPhone, typedPhoneFor } = await load('recruiters/phones.js');
await load('gmail/recruiter-audit.js');   // makes recruiter_contacts, and the conversations tables
const { recruiterDetail, recruiterRoster } = await load('web/queries.js');
const { telHref } = await load('web/format.js');
const { addManualJob, previewManualJob } = await load('sources/manual.js');

const LEE = 'lee@vendor.example';
const gmailRead = (address, phone) => db.prepare(`INSERT INTO recruiter_phones (address, phone, updated_at) VALUES (?, ?, '2026-12-01 10:00:00')`).run(address, phone);

test('phones: a typed number is written like the ones Runner reads', () => {
  for (const text of ['2125550123', '212.555.0123', '+1 212-555-0123', '1 (212) 555 0123']) assert.equal(cleanPhone(text), '(212) 555-0123');
  assert.equal(cleanPhone('212-555-0123 x45'), '(212) 555-0123 ext. 45');
  assert.equal(cleanPhone('+91 98765 43210'), '+91 98765 43210');
  assert.equal(cleanPhone('  '), '');
  for (const bad of ['555-0123', 'call me', '98765 43210 99', '+1 555']) assert.throws(() => cleanPhone(bad), /phone number/);
  assert.equal(telHref('(212) 555-0123 ext. 45'), 'tel:+12125550123,45');
  assert.equal(telHref('+91 98765 43210'), 'tel:+919876543210');
});

test('phones: yours beats the one from Gmail until you clear it', () => {
  gmailRead(LEE, '(212) 555-0100');
  assert.equal(recruiterDetail(LEE).phone, '(212) 555-0100');
  setTypedPhone('Lee@Vendor.example', '646 555 0199');
  assert.equal(recruiterDetail(LEE).phone, '(646) 555-0199');
  assert.ok(recruiterRoster().people.includes(LEE));
  setTypedPhone(LEE, '');
  assert.equal(typedPhoneFor(LEE), '');
  assert.equal(recruiterDetail(LEE).phone, '(212) 555-0100');
  assert.throws(() => setTypedPhone('', '646 555 0199'), /email/);
});

test('phones: adding a job description saves a typed number, and refuses a bad one before saving anything', async () => {
  const jd = 'Role: Machine Learning Engineer\nLocation: Austin, TX\nMust have 8+ years of Python and PyTorch, on a 12 month contract.\nThanks,\nSam';
  const to = 'sam@vendor.example';
  assert.equal(previewManualJob({ jd_text: jd, to_email: LEE }).phone, '(212) 555-0100');
  const jobs = () => db.prepare(`SELECT COUNT(*) n FROM jobs`).get().n;
  await assert.rejects(addManualJob({ jd_text: jd, to_email: to, phone: '123' }), /phone number/);
  await assert.rejects(addManualJob({ jd_text: jd, phone: '6465550111' }), /email/);
  assert.equal(jobs(), 0);
  await addManualJob({ jd_text: jd, to_email: to, phone: '6465550111' }).catch(() => {});   // no readable resume here: the draft itself may fail
  assert.equal(jobs(), 1);
  assert.equal(recruiterDetail(to).phone, '(646) 555-0111');
});
