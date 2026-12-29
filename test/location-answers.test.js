import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { findStatement } = await load('gmail/told/statement.js');

const reply = (mine, theirs) => `${mine}

On Tue, Dec 29, 2026 at 11:53 AM Dana Cole <dana@example.com>
wrote:

${theirs.split('\n').map((l) => `> ${l}`).join('\n')}
>
> On Tue, Dec 29, 2026 at 11:52 AM Jordan Lee <jordan@example.com> wrote:
>
>> I came across your requirement for an ML Engineer in Plano, TX.
`;
const place = (mine, theirs = 'Visa location ??\nThanks & Regard,\nDana Cole || Technical Recruiter') => findStatement(reply(mine, theirs))?.place ?? '';

test('a bare answer to "location?" is where you told them you live', () => {
  assert.deepEqual(findStatement(reply('Hi Dana, H1B and Dallas, TX', 'Visa location ??')), { place: 'Dallas, TX', quote: 'Hi Dana, H1B and Dallas, TX' });
  assert.equal(place('Dallas, TX'), 'Dallas, TX');
  assert.equal(place('H1B, Dallas'), 'Dallas, TX');
  assert.equal(place('Hi Dana,\n\nJersey City, New Jersey. Open to relocate.\n\nBest,\nJordan'), 'Jersey City, NJ');
  assert.equal(place('H1B - Austin, Texas', 'Where are you located?'), 'Austin, TX');
  assert.equal(place('H1B Dallas, TX'), 'Dallas, TX');
  assert.equal(place('Currently Edison, NJ and H1B'), 'Edison, NJ');
});

test('a city in a reply is not where you live when they did not ask, or when the line is about something else', () => {
  assert.equal(place('Dallas, TX', 'Please share your resume.'), '');
  assert.equal(place('I am interested in the Plano, TX role'), '');
  assert.equal(place('Is this onsite in Dallas, TX?\nThanks'), '');
  assert.equal(place('Not Dallas, TX'), '');
  assert.equal(place('Not Edison, NJ'), '');
  assert.equal(place('H1B'), '');
  assert.equal(findStatement('Hi Dana, H1B and Dallas, TX'), null);
});

test('a full sentence still wins over a bare answer', () => {
  assert.equal(place('H1B and Dallas, TX\nI am based in Austin, TX.'), 'Austin, TX');
});

test('a form\'s "Re-Location" question is not a city, and a re-read removes the one an older reader saved', async () => {
  const { correctTold, recordTold, setToldManually, toldFor, toldPlaces } = await load('gmail/told/store.js');
  assert.equal(findStatement('Current Location (City, State):\nRe-Location (Yes / No)'), null);
  assert.equal(findStatement('Current Location (City, State): Dallas, TX\nRe-Location (Yes / No): Yes')?.place, 'Dallas, TX');
  const hit = (place, at, mid) => ({ place, at, mid, quote: 'q', subject: 's' });
  recordTold('p@firm.example', hit('Jersey City, NJ', '2026-12-23 17:15:55', '<1>'));
  recordTold('p@firm.example', hit('Re-Location', '2026-12-23 17:51:30', '<2>'));
  correctTold('<1>', 'Jersey City, NJ');
  correctTold('<2>', '');
  assert.deepEqual(toldPlaces().get('p@firm.example'), ['Jersey City, NJ']);
  assert.equal(toldFor('p@firm.example').place, 'Jersey City, NJ');
  assert.equal(toldFor('p@firm.example').message_id, '<1>');
  setToldManually('p@firm.example', 'Austin, TX');
  correctTold('<1>', '');
  assert.equal(toldFor('p@firm.example').place, 'Austin, TX');
});
