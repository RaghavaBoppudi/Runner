import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

process.env.GMAIL_USER = 'me@example.com';
const { config } = await load('core/config.js');
const { conversationWith, readConversation } = await load('gmail/conversations.js');
const { replyText } = await load('gmail/latest-reply.js');

const plain = (text) => replyText({ plain: text, html: '' });

test('latest reply: the quoted email, signature and wrapped lines are tidied away', () => {
  assert.equal(plain('Hi Jane,\r\n\r\nAre you free at 3?\r\n\r\nThanks & Regards,\r\nMaya Rao\r\nNorthwind Talent\r\n\r\nOn Tue, Dec 1, 2026 at 4:52 PM Jane Doe <me@example.com> wrote:\r\n> Hello'), 'Hi Jane,\n\nAre you free at 3?');
  assert.equal(plain('Sounds good.\n\nOn Tue, Dec 1, 2026 at 4:52 PM Jane Doe <\nme@example.com> wrote:\n\n> Hello'), 'Sounds good.');
  assert.equal(plain('Please send it.\n\nFrom: Jane Doe\nSent: Tuesday, December 1, 2026\nSubject: Hi\n\nOld text'), 'Please send it.');
  assert.equal(plain('The client would like to move ahead with an interview early next\nweek. Which days work?\n- Monday\n- Tuesday'), 'The client would like to move ahead with an interview early next week. Which days work?\n- Monday\n- Tuesday');
});

test('latest reply: a two-line "On … wrote:" and a signature in bold go too', () => {
  assert.equal(plain('I have an H1.\n\nOn Fri, Dec 18, 2026 at 1:12 PM Maya Rao <maya@x.com>\nwrote:\n\n> Hi'), 'I have an H1.');
  assert.equal(plain('sorry\n\n*Thanks & Regard,*\n\n*Maya Rao || Recruiter*'), 'sorry');
});

test('latest reply: ID numbers and birth dates in a filled-in form are hidden, the rest stays', () => {
  assert.equal(plain('DOB\n01/02/1990\n\n4 Digits SSN\n1234\nPassport Number: X1234567\nLast 4 SSN 9876\nLocation: Dallas, TX 75001'),
    'DOB\n(hidden)\n\n4 Digits SSN\n(hidden)\nPassport Number: (hidden)\nLast 4 SSN (hidden)\nLocation: Dallas, TX 75001');
});

test('latest reply: a thank-you in the middle does not cut the rest', () => {
  assert.equal(plain('Hi,\nThank you.\nCan you send your resume?'), 'Hi,\nThank you.\nCan you send your resume?');
});

test('latest reply: an HTML-only email reads as text, and a long one is shortened', () => {
  assert.equal(replyText({ plain: '', html: '<head><style>p { color: red }</style></head><p>Hi\n Jane,</p><p>Call me.</p><div class="gmail_quote">old</div>' }).replace(/\n+/g, '|').replace(/\| /g, '|'), 'Hi Jane,|Call me.');
  const long = plain('word '.repeat(400));
  assert.ok(long.length <= 601 && long.endsWith('word…'));
});

// A stand-in for ImapFlow with All Mail open.
function fakeClient(messages) {
  const searches = [];
  return {
    searches,
    async search(q) { searches.push(q); return messages.filter((m) => (q.threadId ? m.threadId === q.threadId : m.from === 'maya@reply-talent.com')).map((m) => m.uid); },
    async fetchAll(uids) {
      return messages.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, threadId: m.threadId, internalDate: new Date(m.date),
        envelope: { from: [{ address: m.from, name: m.name }], subject: 'Re: ML Engineer', messageId: `<m${m.uid}@x>` }, bodyStructure: { type: 'text/plain', part: '1' } }));
    },
    async download(uid) { return { content: [Buffer.from(messages.find((m) => m.uid === uid).text)] }; },
  };
}

test('latest reply: the newest message in their thread is kept, yours or theirs', async () => {
  const me = config.mailUser || config.senderEmail;
  assert.ok(me);
  const theirs = { uid: 5, threadId: 't1', from: 'maya@reply-talent.com', name: 'Maya Rao', date: '2026-12-01T10:00:00Z', text: 'Are you free?' };
  const mine = { uid: 6, threadId: 't1', from: me, name: 'Jane Doe', date: '2026-12-02T10:00:00Z', text: 'Yes, at 3.' };
  const other = { uid: 9, threadId: 't2', from: me, name: 'Jane Doe', date: '2026-12-05T10:00:00Z', text: 'A new application' };

  await readConversation(fakeClient([theirs, other]), 'maya@reply-talent.com');
  let c = conversationWith('maya@reply-talent.com');
  assert.deepEqual([c.count, c.latest_mine, c.latest_name, c.latest_text, c.latest_id], [1, 0, 'Maya Rao', 'Are you free?', '<m5@x>']);

  const client = fakeClient([theirs, mine, other]);
  await readConversation(client, 'maya@reply-talent.com');
  c = conversationWith('maya@reply-talent.com');
  assert.deepEqual([c.count, c.latest_mine, c.latest_text, c.latest_id, c.message_id], [1, 1, 'Yes, at 3.', '<m6@x>', '<m5@x>']);
  assert.equal(client.searches.find((q) => q.threadId).draft, false);   // an unsent draft is not a reply
});
