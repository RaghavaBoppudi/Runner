# Runner

Runner finds AI/ML contract jobs, picks your best-matching resume for each one, and writes the email to the recruiter.
You read it and approve it; **no recruiter is emailed until you do**.

It runs on your own Mac, with a dashboard in your browser. There is no Runner account or server.

**Who it's for:** people applying to US contract roles corp-to-corp (C2C). Runner skips postings that are W2 only,
limited to citizens or green card holders, or closed to H-1B, and ones that need a security clearance or an in-person
interview. It also skips anything without AI/ML in the job title. Data scientist titles are skipped too, unless they also
name an AI/ML engineering role. To change this, edit the lists in
[`src/matching/filters.js`](src/matching/filters.js).

## Get started

You need:

- A Mac with [Node.js](https://nodejs.org) 22.13 or newer.
- A folder with at least one resume, as `.docx` or `.pdf`.
- An email account that supports app passwords: Gmail, iCloud, Fastmail, Yahoo, Zoho or your own mail server.
  Outlook.com and Hotmail don't work, because Microsoft no longer allows them.

An **app password** is a separate password made for one app. For Gmail, turn on 2-Step Verification, then create one at
[myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).

```sh
git clone https://github.com/RaghavaBoppudi/Runner.git
cd Runner
npm install
npm start
```

Open http://127.0.0.1:7892. The setup page asks for your name, email login, resume folder and email wording, then
Runner starts. Keep the Terminal window open while you use it. Press Ctrl-C to stop, and run `npm start` to start again.

**Runner starts in Dry run**: approved emails go through every step but aren't sent. When you're ready:

1. In Settings, click **Send Test** to email yourself a sample. This one is really sent, even in Dry run.
2. In Settings → Sending, change **Dry run** to **Send it**.

## How it works

1. **Find.** Runner checks [nvoids.com](https://nvoids.com) every minute and [Dice](https://www.dice.com) every 20
   minutes. You can also paste a job description from anywhere.
2. **Match.** It scores each resume by how many of the job's skills it covers. If your best resume scores below 40%,
   you get no draft.
3. **Draft.** It fills in your email template and attaches that resume.
4. **Approve.** You can change the resume, recipient, subject or text, then approve or skip.
5. **Send.** Emails go out one at a time, usually 1 to 2 minutes apart, after a last check against your
   [sending limits](#sending-limits). Or choose **Save to Gmail Drafts** in Settings →
   Sending, and they are saved to your mailbox's Drafts for you to send yourself.

## The dashboard

| Page | What it's for |
|---|---|
| **Drafts** | Review, edit, approve or skip emails. |
| **Sent** | Every email as it went out, plus the ones you skipped and the ones that failed or expired. Open one to get back to its listing on Nvoids or Dice, or to read the saved job description. |
| **Boards** | Dice jobs with no recruiter email, for you to apply to there (a job posted again and again is one row), and ready-made searches on Dice, Insight Global, Indeed and Monster. |
| **Recruiters** | Recruiters you've been in touch with: your emails to them, their phone number and where things stand. |
| **Submissions** | Right-to-represent (RTR) requests from recruiters, and which documents you've sent them. Exports to CSV. |
| **Settings** | Your details, the runner in the logo (girl, boy or neutral), sending, limits, job sources, resumes, blocked recruiters and CSV exports. |

- **Add a job yourself:** paste its description anywhere on a page, or click the pen button. Runner warns you if you've
  already applied.
- **Search or run a command:** press ⌘K.
- **Fix a phone number:** type it on the recruiter's page or in Submissions. Runner won't overwrite it.

### With Gmail

Runner also reads your mail, without changing it, to fill in Recruiters and Submissions. It notes where you've told each
recruiter you live, and warns you when a new job is in a different city. It checks on its own; to read new mail now, click **Scan Gmail** on
Recruiters or Submissions. Other mail providers can send, but don't get these features.

## Sending limits

Runner checks these just before each email goes out. An email over one of the recruiter limits moves to **Needs
attention** for you to decide. Once the daily total is reached, approved emails stay in the queue.

| Limit | Default |
|---|---|
| Emails to one recruiter | 1 a day, 7 a week |
| Same job to the same recruiter | Held for 2 days |
| Emails a day, in total | 200, not counting jobs you pasted |

You can change all of these in Settings. Changes there take effect when you click **Save**, and **Discard** undoes them
before that. You can also:

- **Lock a resume** to a recruiter or company, so they only ever get that one. Do this once a recruiter has submitted
  you with it.
- **Block** a recruiter or company, so Runner never emails them.

A posting less than 10 minutes old can still go out after the daily total is reached, up to 30 extra a day. Approved
emails that don't go out the same day expire, unless you chose to send them later.

## Make it yours

- **Resumes:** add or edit files in your resume folder, then click **Rescan** on Drafts or Boards to update
  waiting drafts. The file name is the resume's name in Runner.
- **Email wording:** edit `templates/email.txt`. Words in braces, like `{title}` and `{greeting}`, are filled in for
  each job. Runner won't send an email that mentions nvoids or a job number, or that gives the job's location in the body.
- **Resume matching:** copy `resume-lanes.example.json` to `resume-lanes.json` and edit it. Most people won't need to.
- **Email login:** edit `.env`, then restart Runner. Everything else is in Settings.
- **Updates:** Runner doesn't check for new versions. To get one, stop it, run `git pull` and `npm install`, then `npm start`.

## Privacy

Your resumes, login and history stay on your Mac, in your resume folder, `.env` and `data/`. Git ignores `.env`,
`data/` and your own template and matching files. The dashboard can't be opened from another device.

Runner connects only to:

- **Your email provider**, to send the emails you approve and, with Gmail, to read your mail.
- **nvoids and Dice**, to read job postings.
- **Hugging Face**, once, to download the small AI model that helps choose between close resumes. It runs on your Mac.
- **Anthropic**, only if you add an `ANTHROPIC_API_KEY` to `.env`. Claude then reads the text of RTR emails to fill gaps
  in Submissions. Runner removes ID numbers first and never sends attachments.

## If something goes wrong

- **Runner needs you:** a banner at the top of the page says what's wrong and links to it. For details, open the Log in
  Settings → Data.
- **An email was interrupted while sending:** it's marked failed. Check your Sent folder before you retry.
- **Few or no drafts:** Settings → Data → Postings shows why each job was skipped.

## Contributing

Run the tests with `npm test`. They need no network access or email account. See [CONTRIBUTING.md](CONTRIBUTING.md) for
how the code is laid out and the ground rules.

To run a second copy with its own data, use `PORT=7893 DATA_DIR=/tmp/runner npm start`.

## License

[MIT](LICENSE). The runners are from Microsoft's [Fluent Emoji](https://github.com/microsoft/fluentui-emoji), also MIT
([notice](public/images/runners/LICENSE.txt)).
