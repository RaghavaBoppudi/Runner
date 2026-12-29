import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { now } = await load('core/time.js');
const { cityState, jobPlaces, samePlace } = await load('text/place.js');
const { toldCheck } = await load('gmail/told/check.js');
const { extractLocation } = await load('text/posting.js');
const { noticeFacts } = await load('drafts/notices.js');
const { buildDraft } = await load('mail/compose.js');
const { draftView } = await load('web/components/draft.js');

const tell = (address, place) => db.prepare(`INSERT INTO told_locations (address, place, source, said_at, quote, updated_at) VALUES (?, ?, 'gmail', ?, 'q', ?)`).run(address, place, now(), now());
let n = 0;
const warns = (place, location_jd, title = 'AI Engineer') => {
  const to_email = `r${++n}@firm${n}-staffing.com`;
  tell(to_email, place);
  return toldCheck({ to_email, body: 'Hi,' }, { location_jd, title }).differs;
};

test('location mentioned: no warning when any of the job\'s places is the one you gave', () => {
  assert.equal(warns('Jersey City, NJ', 'Columbus, OH / SFO, CA / Jersey City, N'), false);
  assert.equal(warns('Charlotte, NC', 'Boston MA or Charlotte NC (100% Onsite)'), false);
  assert.equal(warns('Dallas', 'New Jersey, Dallas, Santa Clara, Chicago'), false);
  assert.equal(warns('San Fransisco, CA', 'San Francisco, CA (Hybrid)'), false);
  assert.equal(warns('Jersey City, NJ', 'Tri-City (NJ, NY or PA) (On-Site)'), false);
  assert.equal(warns('California, Relocation works', 'Irvine, CA'), false);
});

test('location mentioned: no warning for a remote job that also names a city, but one for hybrid', () => {
  assert.equal(warns('Alpharetta, GA', 'Plano Texas - Remote'), false);
  assert.equal(warns('Alpharetta, GA', 'Plano, TX (Hybrid 3 days onsite, 2 days remote)'), true);
  assert.equal(warns('Alpharetta, GA', 'Grand Rapids, MI (No remote)'), true);
});

test('location mentioned: warns when the job gives only a state or only a city', () => {
  assert.equal(warns('Dallas', 'Maryland'), true);
  assert.equal(warns('Jersey City, NJ', 'Plano/Atlanta (Onsite from Day 1)'), true);
  assert.equal(warns('Jersey City, NJ', 'Phoenix (AZ)'), true);
  assert.equal(warns('Dallas, TX', '', 'MS Fabric AI Engineer'), false);   // MS isn't Mississippi here
});

test('location mentioned: a colleague who heard a different city is named; two Gmail addresses are not colleagues', () => {
  tell('ann@one-staffing.com', 'Dallas, TX'); tell('bob@one-staffing.com', 'Jersey City, NJ');
  tell('ann.x@gmail.com', 'Dallas, TX'); tell('bob.x@gmail.com', 'Jersey City, NJ');
  const colleague = (to_email) => toldCheck({ to_email, body: '' }, { location_jd: 'Remote' }).colleague?.address;
  assert.equal(colleague('ann@one-staffing.com'), 'bob@one-staffing.com');
  assert.equal(colleague('ann.x@gmail.com'), undefined);
});

test('samePlace: spelling slips match only within a state; different cities do not', () => {
  assert.equal(samePlace('New York City, NY', 'New York, NY'), true);
  assert.equal(samePlace('Columbus, OH', 'Columbus, GA'), false);
  assert.equal(samePlace('Arlington, MA', 'Burlington, MA'), false);
  assert.equal(samePlace('Texas', 'Plano, TX'), true);
});

test('city read from a posting: lists, street addresses and the word "or"', () => {
  const at = (location_jd) => cityState({ location_jd, title: '' });
  assert.equal(at('Nashville, OR Tampa, FL - Hybrid'), 'Nashville, TN');   // several cities: the first
  assert.equal(at('Charlotte, Atlanta, Minneapolis, Irving TX'), 'Charlotte, NC');
  assert.equal(at('Dallas Parkway, Plano, TX'), 'Plano, TX');
  assert.equal(at('Portland, OR'), 'Portland, OR');
  assert.equal(at('Corpus, Christi, TX'), 'Corpus Christi, TX');
  assert.equal(at('NY / NJ, Tempe, AZ, Brea, CA'), 'Tempe, AZ');
  assert.equal(at('2600 Garcia Ave, Mountain View, CA (Onsite)'), 'Mountain View, CA');
  assert.deepEqual(jobPlaces({ location_jd: 'Plano/Atlanta', title: '' }), ['Plano, TX', 'Atlanta, GA']);
});

test('location on a posting: the label is dropped, and a recruiter\'s name is not a place', () => {
  assert.equal(extractLocation('Role: AI Engineer\nLocation Rocklin, CA\nLong text'), 'Rocklin, CA');
  assert.equal(extractLocation('Location: Princeton, NJ (onsite)'), 'Princeton, NJ (onsite)');
  assert.equal(extractLocation('Regards\nMaya,Northwind Consulting\n'), '');
  assert.equal(extractLocation('Dear Partner,\nMaya\nSome days remote'), '');   // not "Remote": the title may name the city
  assert.equal(extractLocation('Bellevue, Washington Hybrid\n'), 'Bellevue, Washington Hybrid');
});

test('sent to someone else at this company: Gmail is not a company, a firm\'s own domain is', () => {
  const t = now();
  const add = (id, to, status) => {
    db.prepare(`INSERT INTO jobs (id, uid, url, title, jd_text, status, source, scraped_at, updated_at) VALUES (?, 'u', 'https://example.com', ?, ?, 'sent', 'nvoids', ?, ?)`).run(id, `AI Engineer ${id}`, `text ${id}`, t, t);
    const app = db.prepare(`INSERT INTO applications (job_id, resume_folder, resume_path, to_email, subject, body, auto_body, status, sent_at, created_at, updated_at)
      VALUES (?, ?, '/tmp/x.docx', ?, 'AI Engineer - Jane Doe', 'Hi,', 'Hi,', ?, ?, ?, ?)`).run(id, `r${id}`, to, status, status === 'sent' ? t : null, t, t).lastInsertRowid;
    return [db.prepare(`SELECT * FROM applications WHERE id = ?`).get(app), db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id)];
  };
  for (const [i, domain, expected] of [[0, 'gmail.com', 0], [1, 'yahoo.com', 0], [2, 'outlook.com', 0], [3, 'two-staffing.com', 1]]) {
    add(8100000 + i * 10, `first@${domain}`, 'sent');
    const [app, job] = add(8100001 + i * 10, `second@${domain}`, 'draft');
    assert.equal(noticeFacts(app, job).colleagues.length, expected, domain);
    assert.equal(/data-notice="company"/.test(draftView(app, job)), Boolean(expected), domain);
  }
});

test('subject and body: the subject carries the job\'s city, never the one you told the recruiter', () => {
  tell('sam@three-staffing.com', 'Jersey City, NJ');
  const job = { id: 9100001, title: 'AI Architect', location_jd: 'Nashville, OR Tampa, FL', recruiter_email: 'sam@three-staffing.com', jd_text: 'Python' };
  const { subject, body } = buildDraft(job, { folder: 'r1' }, {});
  assert.match(subject, /Nashville, TN/);
  assert.doesNotMatch(`${subject}${body}`, /Jersey City/);
  assert.doesNotMatch(body, /Nashville|Tampa/);
});
