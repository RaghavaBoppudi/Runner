import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { load } from './helpers.js';

const { db } = await load('core/db.js');
const { xlsxTables } = await load('core/xlsx.js');
const { licenseState } = await load('mail/license.js');
const mod = await load('mail/submissions.js');
const { isRtr, rtrRole, clientIn, readAttachment, submissionsPass, submissionRows, i94Ask, statusLine, carriesDocs, useOcr, quotedOrigin } = await load('mail/submissions.js');

const ME = 'me@example.com', MY_RECRUITER = 'priya@my-employer.example';
const mine = new Set([ME]);
const cc = new Set([MY_RECRUITER]);
const person = (address, name = '') => ({ address, name });

// A minimal zip (stored + deflated entries), enough to stand in for an .xlsx.
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text)), n = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, data); centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const SKILL_MATRIX = zip({
  'xl/sharedStrings.xml': '<sst><si><t>Candidate Name</t></si><si><t>Jane Doe</t></si><si><t>Current Location</t></si><si><t>Irving, TX</t></si><si><t>Visa</t></si><si><t>H1B</t></si></sst>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row><row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="s"><v>5</v></c></row></sheetData></worksheet>',
});
// What text recognition gives for a (made-up) Texas licence.
const LICENCE_OCR = `TEXAS
USA
DRIVER LICENSE
4d DL 01234567
1 DOE
2 JANE
8 123 ELM ST
DALLAS, TX 75201-1234
3 DOB 01/02/1990`;

test('submissions: Status from the I-94 back and forth, and which emails carry documents', () => {
  assert.equal(i94Ask('We are unable to pull your I-94 from the CBP site. Can you send a copy?'), 'unable');
  assert.equal(i94Ask("I94 is not showing up on our end"), 'unable');
  assert.equal(i94Ask('Please also share your I-94 copy along with the DL.'), 'asked');
  assert.equal(i94Ask('Please send your DL and visa.'), '');
  assert.equal(i94Ask('We are not able to get your travel history from the CBP site.'), 'unable');
  assert.equal(rtrRole('Raghava Boppudi  - RTR', '', 'Raghava Boppudi'), 'Role not named');   // never your own name
  assert.equal(rtrRole('RTR (Right To Represent)', 'Position: GenAI Engineer\nClient: Acme', 'Raghava Boppudi'), 'GenAI Engineer');
  assert.equal(rtrRole('Rate Confirmation & Right to represent for AI/ML Engineer', '', 'Raghava Boppudi'), 'AI/ML Engineer');
  assert.equal(statusLine('unable', ['i94']), 'RTR sent - unable to pull i94 - i94 copy sent');
  assert.equal(statusLine('asked', []), 'RTR sent - asked for i94');
  assert.equal(statusLine('', []), 'RTR sent');
  assert.equal(statusLine('', ['dl', 'visa', 'matrix']), 'RTR sent - DL and visa copy sent - skill matrix sent');
  assert.equal(statusLine('', ['other']), 'RTR sent - documents sent');
  assert.equal(statusLine('', ['details']), 'RTR sent - details sent');
  assert.equal(carriesDocs([{ name: 'Jane_Doe_Resume.docx' }]), false);               // an application
  assert.equal(carriesDocs([{ name: 'Jane Doe.docx' }]), false);
  assert.equal(carriesDocs([{ name: 'Document.pdf' }]), true);                         // a scan, whatever it's called
  assert.equal(carriesDocs([{ name: 'Resume.docx' }, { name: 'IMG_2041.jpg' }]), true);
  assert.equal(carriesDocs([{ name: 'Skill Matrix.docx' }]), true);
  assert.equal(carriesDocs([{ name: 'image001.png', type: 'image/png', size: 4000 }, { name: 'image002.png', size: 9000 }]), false);   // a signature's logos
  assert.equal(carriesDocs([{ name: 'image.png', type: 'image/png', size: 900_000 }]), true);   // a pasted photo of your DL
});

test('submissions: who a passed-on RTR really came from', () => {
  const skip = new Set(['me@example.com', 'priya@my-employer.example']);
  assert.deepEqual(quotedOrigin('Confirmed.\n\nOn Mon, Dec 14, 2026 at 9:02 AM Jane Doe <me@example.com> wrote:\n> ok\n>> On Sun, Dec 13, 2026 at 8:49 PM Sachin L <sachin@x.example> wrote:', skip),
    { address: 'sachin@x.example', name: 'Sachin L' });
  assert.deepEqual(quotedOrigin('FYI\n\nFrom: Kim Lee [mailto:kim@vendor.example]\nSent: Monday', skip), { address: 'kim@vendor.example', name: 'Kim Lee' });
  assert.equal(quotedOrigin('Please sign the RTR attached.', skip), null);
});

test('submissions: client, implementation partner and vendor company', () => {
  const { partiesIn, companyOf, statusLine: line } = mod;
  assert.deepEqual(partiesIn('Role: AI Engineer\nImplementation Partner: Xebia\nEnd Client: Delta Airlines\nLocation: Alpharetta, GA'), { client: 'Delta Airlines', prime: 'Xebia' });
  assert.deepEqual(partiesIn('Senior Data Scientist :: San Jose, CA with the client: Tech Mahindra/ Cisco'), { client: 'Cisco', prime: 'Tech Mahindra' });
  assert.equal(companyOf('Thanks,\nShubh Kumar\nGTech LLC\n(469) 224-4692', 'skumar@greattechglobal.com'), 'GTech LLC');
  assert.equal(companyOf('Thanks,\nShubh', 'skumar@greattechglobal.com'), 'Greattechglobal');
  assert.equal(companyOf('Thanks', 'someone@gmail.com'), '');
  assert.equal(line('', ['diploma', 'i94', 'dl']), 'RTR sent - DL, i94 and diploma copy sent');
  assert.equal(line('', [], { pp: true }), 'RTR sent - PP number requested');
  const { kindByName } = mod;
  assert.deepEqual(['DL_front.jpg', 'Driving License.pdf', 'H1B Visa.pdf', 'I-797.pdf', 'I94.pdf', 'Passport.jpg', 'MS Diploma.pdf', 'Skill Matrix.xlsx', 'Jane_Resume.docx', 'Document.pdf']
    .map(kindByName), ['dl', 'dl', 'visa', 'visa', 'i94', 'passport', 'diploma', 'matrix', 'resume', '']);
});

test('submissions: what counts as an RTR, and the role and client it names', () => {
  assert.equal(isRtr('RTR for ML Engineer', ''), true);
  assert.equal(isRtr('Re: AI Engineer - Dallas, TX', 'Please confirm the Right to Represent below.'), true);
  assert.equal(isRtr('ML Engineer opening', 'We are hiring. Send your resume.'), false);
  assert.equal(isRtr('Strtr Inc newsletter', ''), false);
  assert.equal(rtrRole('RTR: Senior Machine Learning Engineer - Austin, TX', ''), 'Senior Machine Learning Engineer');
  assert.equal(rtrRole('Re: RTR for GenAI Engineer', ''), 'GenAI Engineer');
  assert.equal(clientIn('Role: ML Engineer\nClient: Northwind Bank\nLocation: Austin, TX'), 'Northwind Bank');
  // The RTR form's own sentence names the role.
  assert.equal(rtrRole('RTR', 'I authorize Adam InfoTech to represent me exclusively for the position of Python AI Developer, Location NYC NY'), 'Python AI Developer');
  assert.equal(rtrRole('Details Required', 'Job Title: Senior AI Engineer\nLocation: Tampa, FL and Colorado'), 'Senior AI Engineer');
  assert.equal(mod.roleLocationIn('Job Title: Senior AI Engineer\nLocation: Tampa, FL and Colorado\nClient: Bilvanties'), 'Tampa, FL and Colorado');
  assert.equal(mod.roleLocationIn('> Location : Remote'), 'Remote');
  assert.equal(mod.roleLocationIn('Please send your RTR'), '');
  assert.equal(mod.shortRole('AI/ML Developer Location: Philadelphia PA'), 'AI/ML Developer');
  assert.equal(rtrRole('Re: Rate Confirmation (RTR ) - Coforge / American Airlines -:Priyanka- Final Round In Person Interview Senior AI Engineer @ Dallas, TX', '', 'Raghava Boppudi'), 'Senior AI Engineer');
});

test('submissions: ID numbers are taken out before anything is sent to Claude', async () => {
  const { redact, aiPrompt } = await load('mail/submissions-ai.js');
  const text = redact('Full Name: Jane Doe\nDOB: 01/02/1990\nSSN: 123-45-6789\nPassport No: Z1234567\nDL #: 12345678\nI-94 Record Number: 98765432101\nPhone: 469-555-0142\nCurrent Location: Plano, TX');
  assert.doesNotMatch(text, /1990|6789|Z1234567|12345678|98765432101/);
  assert.match(text, /469-555-0142/);                    // a phone, written as one, stays
  assert.match(text, /Plano, TX/);
  assert.match(text, /DOB: \[removed\]/);
  assert.doesNotMatch(aiPrompt({ rtr: { subject: 'RTR', text: 'my ssn is 123 45 6789' }, parent: null, replies: [] }), /6789/);
});

test('submissions: a licence scan gives its state; a visa or I-797 does not', () => {
  assert.deepEqual(licenseState(LICENCE_OCR), { state: 'TX', stateName: 'Texas', city: 'Dallas', quote: 'TEXAS / DALLAS, TX 75201-1234' });
  const va = licenseState('Commonwealth of Virginia\nDRIVER\'S LICENSE\n100 MAIN ST\nRICHMOND, VA 23219');
  assert.equal(`${va.state} ${va.city}`, 'VA Richmond');
  assert.equal(licenseState('UNITED STATES OF AMERICA\nVISA\nH-1B\nCHENNAI'), null);
  assert.equal(licenseState('I-797A Approval Notice\nTexas Service Center\nDepartment of Homeland Security'), null);
  assert.equal(licenseState('Hello, here is my resume'), null);
});

test('submissions: a skill matrix .xlsx gives where you told them you live', async () => {
  assert.match(xlsxTables(SKILL_MATRIX).plain, /Current Location\tIrving, TX/);
  const got = await readAttachment('Skill Matrix.xlsx', SKILL_MATRIX, { ocr: async () => '' });
  assert.equal(got.told.place, 'Irving, TX');
  const scan = await readAttachment('scan.jpg', Buffer.from('jpeg'), { ocr: async () => LICENCE_OCR });
  assert.equal(scan.dl.state, 'TX');
});

// An email with a text part ('1') and attachments ('2', '3', …).
const message = ({ uid, from, to = [person(ME)], subject, date, text, thread, files = [], headers = '' }) => ({
  uid, threadId: thread, internalDate: new Date(date), headers: Buffer.from(headers), files,
  envelope: { from: [from], to, subject, messageId: `<m${uid}@example.com>` },
  bodyStructure: files.length
    ? { type: 'multipart/mixed', childNodes: [{ type: 'text/plain', part: '1' }, ...files.map((f, i) => ({ type: 'application/octet-stream', part: String(i + 2), disposition: 'attachment', dispositionParameters: { filename: f.name }, size: f.bytes.length }))] }
    : { type: 'text/plain', part: '1' },
  parts: { 1: Buffer.from(text), ...Object.fromEntries(files.map((f, i) => [String(i + 2), f.bytes])) },
});

// A stand-in ImapFlow client: UID ranges, thread search, and "from:me to:x" searches.
function fakeClient(mail) {
  return {
    mailbox: { uidValidity: 3n },
    async search(q) {
      if (q.threadId) return mail.filter((m) => m.threadId === q.threadId).map((m) => m.uid);
      if (q.uid) {
        const from = Number(String(q.uid).split(':')[0]);
        const sent = /^from:me /.test(q.gmraw ?? '');   // your sent mail that might carry documents
        const uids = mail.filter((m) => m.uid >= from && (sent ? m.envelope.from[0].address === ME : m.envelope.from[0].address !== ME)).map((m) => m.uid);
        return uids.length ? uids : [Math.max(...mail.map((m) => m.uid))];
      }
      const id = /rfc822msgid:(\S+)/.exec(q.gmraw ?? '')?.[1];
      const pair = /^\{from:(\S+) to:\S+\}/.exec(q.gmraw ?? '')?.[1];
      if (pair) return mail.filter((m) => m.envelope.from[0].address === pair || m.envelope.to.some((p) => p.address === pair)).map((m) => m.uid);
      if (id) return mail.filter((m) => m.envelope.messageId === `<${id}>`).map((m) => m.uid);
      const hits = (a, who) => a === who || a.endsWith(`@${who}`);
      const to = /from:me to:(\S+)/.exec(q.gmraw)?.[1];
      if (to) return mail.filter((m) => m.envelope.from[0].address === ME && m.envelope.to.some((p) => hits(p.address, to)) && m.files.length).map((m) => m.uid);
      const from = /from:(\S+)/.exec(q.gmraw)[1];
      return mail.filter((m) => hits(m.envelope.from[0].address, from) && /i-?94/i.test(m.parts[1].toString())).map((m) => m.uid);
    },
    async fetchAll(uids) { return mail.filter((m) => uids.includes(m.uid)); },
    async download(uid, part) { return { content: [mail.find((m) => m.uid === uid).parts[part]] }; },
  };
}

test('submissions: reads RTRs, leaves out your own recruiters, finds your documents, and flags a role through two vendors', async () => {
  const rtrText = 'Hi Jane,\n\nRole: Machine Learning Engineer\nClient: Northwind Bank\nLocation: Austin, TX\n\nPlease reply with the RTR below and your DL, visa copy and skill matrix.\n\nThanks,\nLee Chan\nAcme Staffing LLC\nDirect: 469-555-0142';
  const mail = [
    message({ uid: 1, from: person('lee@acme-staffing.example', 'Lee Chan'), subject: 'RTR - Machine Learning Engineer', date: '2026-11-02T10:00:00Z', text: rtrText, thread: 't1' }),
    message({ uid: 2, from: person(ME), to: [person('lee@acme-staffing.example')], subject: 'Re: RTR - Machine Learning Engineer', date: '2026-11-02T11:00:00Z', thread: 't1',
      text: 'I, Jane Doe, give Acme Staffing the right to represent me.\n\nI am currently based in Plano, TX.', files: [
        { name: 'Document.pdf', bytes: Buffer.from('%PDF scan') }, { name: 'Skill Matrix.xlsx', bytes: SKILL_MATRIX }] }),
    // Your own recruiter's RTR: not a submission.
    message({ uid: 3, from: person(MY_RECRUITER, 'Priya'), subject: 'RTR for Data Scientist', date: '2026-11-03T10:00:00Z', text: 'Please sign the RTR.', thread: 't3' }),
    // Your recruiter passes on another vendor's RTR: counted, under that vendor.
    message({ uid: 13, from: person(MY_RECRUITER, 'Priya'), subject: 'Re: Right to Represent (RTR) - AI Python Engineer - Phoenix, AZ', date: '2026-11-06T10:00:00Z', thread: 't13',
      text: 'Yes I confirm the rate.\n\nOn Tue, Nov 5, 2026 at 8:49 PM Sachin Lavaniya <\nsachin@far-vendor.example> wrote:\n> Hi Jane, please confirm your Right to Represent for AI Python Engineer.' }),
    // The same role and client through another vendor, never answered.
    message({ uid: 4, from: person('sam@other-vendor.example', 'Sam Roy'), subject: 'RTR: Machine Learning Engineer', date: '2026-11-04T10:00:00Z', text: rtrText.replace('Lee Chan', 'Sam Roy').replace('Acme Staffing LLC', 'Other Vendor Inc'), thread: 't4' }),
    // A second message in the first thread mentioning the RTR again: same submission, not counted twice.
    message({ uid: 5, from: person('lee@acme-staffing.example', 'Lee Chan'), subject: 'Re: RTR - Machine Learning Engineer', date: '2026-11-02T12:00:00Z', text: 'Got the RTR, thanks!', thread: 't1' }),
    // Lee can't pull the I-94; you send it two days later in a new email with an unrelated subject.
    message({ uid: 8, from: person('lee@acme-staffing.example', 'Lee Chan'), subject: 'Re: RTR - Machine Learning Engineer', date: '2026-11-03T09:00:00Z', thread: 't1',
      text: 'Thanks Jane. We are unable to pull your I-94, please send a copy.\n\n> On Nov 2 Jane wrote: I94' }),
    message({ uid: 9, from: person(ME), to: [person('kim@acme-staffing.example')], subject: 'Copies', date: '2026-11-04T09:00:00Z', thread: 't9',
      text: 'Hi Kim, please find attached.', files: [{ name: 'Document.pdf', bytes: Buffer.from('%PDF i94 scan') }] }),
    // Your application to Sam with only a resume: not documents.
    message({ uid: 10, from: person(ME), to: [person('sam@other-vendor.example')], subject: 'ML Engineer - Jane Doe', date: '2026-11-03T09:00:00Z', thread: 't10',
      text: 'Please find my resume attached.', files: [{ name: 'Jane_Doe_Resume.docx', bytes: Buffer.from('docx') }] }),
    // In Sam's own thread, a reply with just a resume still counts, and "travel history" is the I-94.
    message({ uid: 12, from: person(ME), to: [person('sam@other-vendor.example')], subject: 'Re: RTR: Machine Learning Engineer', date: '2026-11-05T09:00:00Z', thread: 't4',
      text: "Hi Sam, there seems to be an issue with my travel history. Here's a copy I pulled a couple days ago.", files: [{ name: 'Jane_Doe_Resume.docx', bytes: Buffer.from('docx') }] }),
    // A mailing list that says RTR.
    message({ uid: 6, from: person('jobs@board.example'), subject: 'RTR jobs this week', date: '2026-11-05T10:00:00Z', text: 'RTR', thread: 't6', headers: 'List-Id: <jobs.board.example>\r\n' }),
  ];
  useOcr(async (bytes) => (bytes.toString().includes('i94') ? 'Most Recent I-94\nAdmission I-94 Record Number 123456789\nClass of Admission H1B' : ''));
  await submissionsPass(fakeClient(mail), { mine, cc });
  const { rows, fromRecruiters } = submissionRows(cc);
  assert.deepEqual(rows.map((r) => r.sender).sort(), ['lee@acme-staffing.example', MY_RECRUITER, 'sachin@far-vendor.example', 'sam@other-vendor.example']);
  assert.equal(rows.find((r) => r.sender === 'sachin@far-vendor.example').via, 'Priya');
  assert.equal(rows.find((r) => r.sender === 'sachin@far-vendor.example').sender_name, 'Sachin Lavaniya');
  assert.deepEqual(fromRecruiters.map((r) => r.sender), [MY_RECRUITER]);   // Priya's own RTR: counted, marked as your recruiter's
  // Take Priya off the Cc list: the mark goes, and her passed-on RTR shows as hers, with nothing read again.
  const after = submissionRows(new Set()).rows;
  assert.equal(after.filter((r) => r.recruiter).length, 0);
  assert.ok(after.some((r) => r.sender === MY_RECRUITER && r.role === 'AI Python Engineer'));
  const lee = rows.find((r) => r.sender === 'lee@acme-staffing.example');
  assert.equal(lee.role, 'Machine Learning Engineer');
  assert.equal(lee.client, 'Northwind Bank');
  assert.equal(lee.job_location, 'Austin, TX');
  assert.equal(lee.phone, '(469) 555-0142');
  assert.equal(lee.rtr_count, 1);
  assert.ok(lee.docs_at);
  assert.equal(lee.docs_files, 'Document.pdf, Skill Matrix.xlsx');   // both emails, the same name once
  // The first scan can't be read here, so its name shows; the second is the I-94 the email says it is.
  assert.equal(lee.status, 'RTR sent - unable to pull i94 - i94 copy sent - skill matrix and "Document.pdf" sent');
  assert.equal(lee.role_location_shown, 'Austin, TX');
  assert.equal(lee.told, 'Plano, TX');            // the email's own words beat the attachment
  assert.equal(lee.told_source, 'email');
  assert.equal(lee.vendor_company, 'Acme Staffing LLC');
  const sam = rows.find((r) => r.sender === 'sam@other-vendor.example');
  assert.equal(sam.docs_files, 'Jane_Doe_Resume.docx');   // the reply in its thread, not the separate application
  assert.equal(sam.status, 'RTR sent - unable to pull i94 - i94 copy sent - resume sent');

  // A new RTR thread for the same role from Lee adds to the count.
  mail.push(message({ uid: 14, from: person('lee@acme-staffing.example', 'Lee Chan'), subject: 'RTR - Machine Learning Engineer', date: '2026-11-20T10:00:00Z', text: rtrText, thread: 't7' }));
  await submissionsPass(fakeClient(mail), { mine, cc });
  assert.equal(submissionRows(cc).rows.find((r) => r.sender === 'lee@acme-staffing.example').rtr_count, 2);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM submissions`).get().n, 4);
});

test('submissions: an RTR titled just "RTR" takes its role and the job\'s location from the email it answered', async () => {
  const { useAiCaller } = await load('mail/submissions-ai.js');
  const { submissionsCsv } = await load('web/pages/submissions.js');
  const { setSubmissionField } = mod;
  const abdul = person('fardeen@yochana.example', 'Abdul Fardeen');
  const mail = [
    message({ uid: 20, from: abdul, subject: 'Senior AI Engineer', date: '2026-12-01T10:00:00Z', thread: 'ta',
      text: 'Job Title: Senior AI Engineer\nLocation: Tampa, FL and Colorado\nClient: Bilvanties Technologies' }),
    message({ uid: 21, from: person(ME), to: [abdul], subject: 'Re: Senior AI Engineer', date: '2026-12-01T12:00:00Z', thread: 'ta',
      text: 'Hi Abdul,\n\nI am based out of Florida but am willing to relocate to Colorado.\n\nOn Mon, Dec 1, 2026 at 10:00 AM Abdul Fardeen <fardeen@yochana.example> wrote:\n> Job Title: Senior AI Engineer\n> Location: Tampa, FL and Colorado' }),
    // Gmail puts the RTR in a new thread: its subject changed.
    message({ uid: 22, from: abdul, subject: 'RTR', date: '2026-12-02T10:00:00Z', thread: 'tb', text: 'Please confirm the RTR below and send your DL and visa.\n\nThanks\nAbdul Fardeen',
      headers: 'In-Reply-To: <m21@example.com>\r\nReferences: <m20@example.com> <m21@example.com>\r\n' }),
    message({ uid: 23, from: person(ME), to: [abdul], subject: 'Re: RTR', date: '2026-12-02T11:00:00Z', thread: 'tb', text: 'I confirm. Please find attached.',
      files: [{ name: 'DL_front.jpg', bytes: Buffer.alloc(60_000, 1) }, { name: 'H1B Visa.pdf', bytes: Buffer.from('%PDF scan') }] }),
  ];
  useOcr(async (bytes, name) => (/\.jpg$/.test(name) ? LICENCE_OCR : ''));
  const prompts = [];
  process.env.ANTHROPIC_API_KEY = 'test-key';
  useAiCaller(async (model, prompt) => { prompts.push({ model, prompt }); return { role: 'Senior AI Engineer', role_location: 'Tampa, FL', location_told: 'Florida', i94: '', passport_number_asked: false }; });
  try {
    await submissionsPass(fakeClient(mail), { mine, cc });
  } finally { delete process.env.ANTHROPIC_API_KEY; useAiCaller(null); }
  const row = submissionRows(cc).rows.find((r) => r.sender === 'fardeen@yochana.example');
  assert.equal(row.role, 'Role not named');                 // the RTR alone…
  assert.equal(row.role_shown, 'Senior AI Engineer');       // …and the email it answered
  assert.equal(row.role_location_shown, 'Tampa, FL and Colorado');
  assert.match(row.told, /Florida/);
  assert.equal(row.dl_state, 'TX');
  assert.equal(row.status, 'RTR sent - DL and visa copy sent');
  assert.equal(row.link_message_id, '<m23@example.com>');   // your reply, to see which licence you sent
  // Claude was asked once, with the email the RTR answered, and nothing but text.
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].model, 'claude-haiku-5-5');
  assert.match(prompts[0].prompt, /<replied_to subject="Re: Senior AI Engineer">/);
  assert.equal(JSON.parse(row.ai).role, 'Senior AI Engineer');

  // IP/Client is yours: kept by thread, and in the export.
  setSubmissionField(row.id, 'client', 'Bilvanties / Genpact');
  const csv = submissionsCsv();
  assert.deepEqual(csv.columns, ['Date', 'Name', 'Email', 'Phone Number', 'IP/Client', 'Role', 'Location', 'License used', 'Status', 'Thread']);
  const out = csv.rows.find((r) => r.Email === 'fardeen@yochana.example');
  assert.equal(out['IP/Client'], 'Bilvanties / Genpact');
  assert.match(out.Location, /^Tampa, FL and Colorado - .*Florida/);
  assert.equal(out.Date, '12/2/26');
});

test('submissions: a vendor you sent documents or a passport number to gets a row even with no RTR', async () => {
  db.exec(`DELETE FROM state WHERE key LIKE 'submissions%'`);
  const mail = [
    message({ uid: 1, from: person('shubham@payrate.example', 'Shubham Jadhav'), subject: 'Pay Rate - Senior Data Engineer', date: '2026-12-01T10:00:00Z', thread: 'p1',
      text: 'Hi Jane, please share your passport number, DL and visa copy for the Senior Data Engineer role.' }),
    message({ uid: 2, from: person(ME), to: [person('shubham@payrate.example')], subject: 'Re: Pay Rate - Senior Data Engineer', date: '2026-12-01T11:00:00Z', thread: 'p1',
      text: 'Hi Shubham,\n\nPassport Number: P1234567\nDOB: 01/02/1990\n\nThanks,\nJane', files: [{ name: 'Offer Letter.pdf', bytes: Buffer.from('%PDF x') }] }),
    // Just a resume to someone: not a submission.
    message({ uid: 3, from: person(ME), to: [person('hr@elsewhere.example')], subject: 'Application', date: '2026-12-02T09:00:00Z', thread: 'p3',
      text: 'Resume attached.', files: [{ name: 'Jane_Doe_Resume.docx', bytes: Buffer.from('docx') }] }),
    // A colleague of a vendor whose RTR is on file: that RTR's row has it.
    message({ uid: 4, from: person('ana@acme-staffing.example', 'Ana'), subject: 'RTR - Platform Engineer', date: '2026-12-03T10:00:00Z', thread: 'p4', text: 'Please confirm the RTR for Platform Engineer.' }),
    message({ uid: 5, from: person(ME), to: [person('bo@acme-staffing.example')], subject: 'docs', date: '2026-12-04T10:00:00Z', thread: 'p5',
      text: 'DL attached.', files: [{ name: 'Document.pdf', bytes: Buffer.from('%PDF y') }] }),
  ];
  for (let i = 0; i < 4 && await submissionsPass(fakeClient(mail), { mine, cc }); i++);
  for (let i = 0; i < 4 && await submissionsPass(fakeClient(mail), { mine, cc }); i++);
  const rows = submissionRows(cc).rows;
  const shubham = rows.find((r) => r.sender === 'shubham@payrate.example');
  assert.ok(shubham, 'no row for a vendor you sent your passport number to');
  assert.equal(shubham.status, 'No RTR - passport number, date of birth and "Offer Letter.pdf" sent');
  assert.ok(!rows.some((r) => r.sender === 'hr@elsewhere.example'));
  assert.ok(!rows.some((r) => r.sender === 'bo@acme-staffing.example'));

  // Your recruiter's RTR that doesn't name the vendor, and the vendor you sent your details and I-94 to that day.
  mail.push(
    message({ uid: 6, from: person(MY_RECRUITER, 'Priya'), subject: 'Re: Rate Confirmation', date: '2026-12-10T13:49:00Z', thread: 'h6', text: 'Please send the signed RTR.' }),
    message({ uid: 7, from: person('hari@adam.example', 'Hari Ram'), subject: 'Please Fill the Details', date: '2026-12-10T13:21:00Z', thread: 'h7', text: 'Please share the H1B and DL copy.' }),
    message({ uid: 8, from: person(ME), to: [person('hari@adam.example')], subject: 'Re: Please Fill the Details', date: '2026-12-10T14:00:00Z', thread: 'h7',
      text: 'Job Title Applying For Python AI Developer\nPassport Number P1234567\nD.O.B and Year 01/02/1990\nlast 4 Digits SSN Number 1234' }),
    message({ uid: 9, from: person(ME), to: [person('hari@adam.example')], subject: 'Re: Please Fill the Details', date: '2026-12-10T14:26:00Z', thread: 'h7',
      text: "Here's my i94, Hari.", files: [{ name: 'I94.pdf', bytes: Buffer.from('%PDF z') }] }),
  );
  for (let i = 0; i < 6 && await submissionsPass(fakeClient(mail), { mine, cc }); i++);
  for (let i = 0; i < 6 && await submissionsPass(fakeClient(mail), { mine, cc }); i++);
  const after = submissionRows(cc).rows;
  const hari = after.find((r) => r.sender === 'hari@adam.example');
  assert.ok(hari, 'no row for Hari');
  assert.equal(hari.via, 'Priya');
  assert.match(hari.status, /^RTR sent - i94 copy sent - passport number, date of birth and SSN sent$/);
  assert.ok(!after.some((r) => r.sender === MY_RECRUITER && r.subject === 'Re: Rate Confirmation'), 'the recruiter\'s RTR is joined to Hari\'s row');
});
