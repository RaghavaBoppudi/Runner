# Runner

Runner watches [nvoids.com](https://nvoids.com) every minute for new AI/ML job postings. For each one it picks the
best-matching resume from your resume folder (Word or PDF) and writes an email to the recruiter with that resume
attached. **Nothing goes out until you approve it**, and you can have approved emails saved to your **Drafts** to send
yourself instead. Sending is paced like a person and re-checked against your rules first. Everything is logged.

Runner runs on your own Mac. Your resumes, your email login and everything it finds stay there: there is no Runner
server, account or tracking. See [Privacy](#privacy).

## Install

Needs Node 22.13 or newer. In Terminal:

```sh
git clone https://github.com/RaghavaBoppudi/Runner.git
cd Runner
npm install
npm start
```

Then open http://127.0.0.1:7892/setup. Leave the Terminal window open; `npm start` is how Runner runs — Ctrl-C
stops it, run it again to start it back up.

## How it works

```
every 60s ─► nvoids listing ─► new job ids only ─► open each posting (recruiter email + full JD)
                                                     │
                     filters: skip W2/C2H-only, citizens/GC-only, no-H1B, clearance,
                     consultant hotlists & "resume of my consultant" posts, non-engineering
                     titles (BA/PM/QA/SAP/Salesforce…); keep only AI/ML roles (an AI/ML term
                     in the title, or MIN_AI_JD_TERMS AI/ML technologies in the JD); flag doubtful ones
                                                     │
              score every resume in your resume folder against the JD (local AI model +
              skill keywords; no data leaves your Mac). Below MIN_MATCH_SCORE → no draft.
              A vendor LOCK overrides the pick.
                                                     │
                                                     ▼
                       Queue: New (posted < 10 min ago) · Needs attention · Ready
                       you can change the resume, To, subject or text → Approve → queue
                                                     │
                                                     ▼
       MAILER, one email at a time: re-check rules (lock → repost → same-day → weekly cap)
       → send (or save to Drafts) → log + Sent_History.md → wait 60–120 s (10–20 s for priority) → next
```

## Setup (one time)

The setup page (http://127.0.0.1:7892/setup, shown the first time you run `npm start`) asks for:

1. **You**: name and contact details for your signature.
2. **Email**: your provider (Gmail, iCloud, Fastmail, Yahoo, Zoho, or any SMTP server), your address and an **app
   password**, which is a password made for one app, not your normal one. Gmail: turn on 2-Step Verification, then
   [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords). Test Login checks it. Also: whether
   approved emails are **sent** or **saved to your Drafts** (switchable later in Settings). Outlook.com and Hotmail
   can't be used: Microsoft no longer lets apps sign in with a password.
3. **Resumes**: the folder they're in. Every `.docx` or `.pdf` directly in it is one resume.
4. **Your email**: what recruiters receive. Placeholders: `{title}`, `{greeting}`, `{a_title}`, `{client_part}`,
   `{experience_line}`, `{background_line}`, `{closing}`, `{signature_block}`. Any email mentioning "nvoids", a job ID
   or the job's location is blocked. Edit it later in `templates/email.txt`.

Runner starts in **Dry run**: everything runs except sending. Send yourself a test from Settings, then switch Dry run
off. Every other setting is in `.env` (see `env.example`). Setup only answers on this Mac, never remotely; to see it
again without changing anything, open `/setup/preview`.

## Dashboard

The home page is four tiles — **Queue**, **Sent**, **Boards** and **Recruiters** — each a plain link in, with a
count on it where one is useful (Queue: how many are waiting on you; Sent: how many went out today; Recruiters:
how many Runner knows, from your sends and your Gmail). Open one and a
second row of tabs appears under the header so you can switch between those four without coming back to the tiles.
The header itself is just the brand (back to the tiles), a search button in the middle, and **Refresh** and
**Settings** in the corner — the same two icons on every page. A floating button, bottom right, opens **New draft
from a JD** from wherever you are.

| Page | What's there |
|---|---|
| **Queue** | The drafts on the left (**New** in the last 10 min, **Needs attention**: held or failed, **Ready**, then **Queued** in sending order), the open email in the middle, its job description and match details on the right. It opens on the top draft; **Approve** or **Skip** moves straight to the next one, which is already loaded. A queued email can still be edited (it keeps its place) or pulled back. |
| **Sent** | Everything sent, skipped, failed or expired on the left, searchable by anything in it; the one you pick on the right, exactly as it went out, with the attached resume to open or download. |
| **Boards** | Fixed searches on the job boards you'd otherwise check by hand; open one in Firefox. |
| **Recruiters** | Everyone you've emailed or told where you live, plus every recruiter in your Gmail (see below), their status and phone number if you have one; pick one to see their locks, every email you've sent them, and your status with them. |
| **Settings** | Sending and watcher switches, Gmail, dry run, daily cap, test email, CC list, rescue, today's numbers, your data (resumes, Log, Postings, `Sent_History.md`, CSV exports), resume locks and the blocked list. |

**New draft from a JD:** paste a job description anywhere outside a text field, or use the floating button bottom
right. The screen shows the JD beside what Runner read from it (recruiter, role, location) and any duplicate before
anything is saved; fix a field if needed and press **⌘↩**. A duplicate never blocks: you can create it anyway, send
it now, resend the same resume, or replace the earlier one.

**⌘K** opens the command bar: go to any page, pause or resume sending and the watcher, refresh, rescue, re-match,
send a test, export, switch theme, or search everything (emails, names, phone numbers, companies, job numbers).

**Refresh** (header, every page) checks nvoids and Dice for new postings, then re-reads your resume folder and
re-matches everything in Ready and every Apply-on-Dice / low-fit posting against it — one button for both. The same
re-match also happens on its own, quietly, whenever the background watchers find something new, so you don't have to
remember to click it.

Anything that needs you (mail not connected, a failed check, failed sends, sending or the watcher paused) is said
once, in a banner under the header, linking to where it's fixed. The header itself only carries Dry run when it's on.

Look: the system font, Apple-style neutrals and one blue accent; dark by default, and Settings → Appearance switches
to light (the choice stays). There is no build step: the stylesheet is plain CSS in cascade layers on design tokens
(`public/css/`), and the browser code is native ES modules (`public/js/`). See CONTRIBUTING.md for the layout.

The CC list can also be set in `.env` as `CC_EMAILS`. Once you save a list in Settings, that saved list takes precedence over `.env`; clear the field and save to remove all CC recipients.

## Vendor rules

A vendor is the exact address: `abc@cdf.com` and `abc@cvb.com` are different vendors. The rules
are checked right before each send, one email at a time, so a backlog is always judged against
what has really gone out.

| Rule | What happens | Your options when held |
|---|---|---|
| **Permanent lock** (Settings → Resume locks) | The vendor only ever gets the locked resume folder. Drafts use it from the start. If you lock after a draft exists, the text is rewritten for the locked resume (or held if you edited it). If the locked file is missing, or fits the job below `MIN_MATCH_SCORE`, the email is held and no other resume is substituted. | Switch to locked resume · Retry · Skip |
| **Repost** | Held if the same vendor already got the same job title within 30 days, or a ≥70%-identical JD within 3 hours. | Not a repost, send anyway · Skip |
| **Same-day** | A vendor never gets two **different** resumes on the same day. The same resume twice is fine. | Use today's resume · Send tomorrow · Skip |
| **Weekly cap** | At most 3 emails per address per calendar week (resets Monday). | Send next week · Skip |
| **Daily cap** | At most 200 scraped nvoids emails per day by default (`DAILY_SEND_CAP`); manual entries bypass and do not count toward this cap. Other vendor rules still apply. | — |

Draft-only warnings (nothing is blocked): the posting has a nvoids "hotlist" tag, a bench-sales
signature, words nvoids scrubbed such as "(No )", a work-authorization status in the title,
"local only", or a W2 mention; the JD is thin; someone else at the same company got a different
resume; or the same JD already went out through another vendor (double-submission risk).

The bot can't tell when a vendor submits you. Add the lock yourself when that happens.

## Resumes

The bot reads every `.docx` file placed directly in `RESUMES_DIR`. To add a resume, copy its Word file
there; its filename (without `.docx`) is its name in the dashboard and in vendor locks. For example,
`AI Resume.docx` appears as **AI Resume**. Edited resumes are re-read automatically.

**Match %** = the share of the JD's *weighted* skills that the resume also has (`src/matching/matcher.js`, using the
~300-skill list in `src/matching/vocab.js` ported from the Python mailer). A skill counts more when it's in the job
title (×2.5) or a "Required/Skills" section (×1.5); common ones (Python, SQL, "AI", "machine learning") count
half, and skills only under "Preferred" count a quarter. Related tools earn partial credit (PyTorch toward
TensorFlow), and "AWS or Azure" is satisfied by either. Terms missing from the vocabulary are also scored
when found in explicit skill/technology lists or clauses such as "experience with X"; those terms are
matched literally against each resume. nvoids' auto-generated `Keywords:` line and the recruiter's
signature are ignored. Low-fit scraped postings retain their ranking and missing-keyword details in
Postings (Settings → Data); older low-fit postings can be re-scored there with the current matcher.

The Review list keeps priority postings separate from standard ones; each group is sorted by the best
match across your resumes, with the selected resume shown alongside it.

**Which resume is attached** is always whichever scores highest, with near-ties (within `tie_gap` in
**`resume-lanes.json`**) going to the local AI model's similarity instead. That file also tunes the scoring itself —
job families, stack clusters, a family-mismatch penalty, seniority fit — without a restart. It's yours and
gitignored; until you make one, Runner uses the neutral `resume-lanes.example.json` (copy it to start). A vendor
**lock** (Settings → Resume locks) overrides the pick for one recruiter, same as always.

## Drafts mode

With Drafts mode on (Settings, or `DELIVERY_MODE=drafts`), an approved email is built exactly as it
would be sent and saved to your mailbox's Drafts folder instead, over IMAP with the same app password. Open your
mail app, read it, and press Send yourself. Drafts count like sends for the daily cap and the repeat-email rules, and
show as "In your Drafts" in Sent.

## Keeping up to date

Settings → **Updates** checks GitHub every few hours. **Update** pulls the new version, installs any new packages and
restarts. If you've changed Runner's code yourself, it leaves updating to you (`git pull`).

If nvoids changes its pages and Runner can't read them, a red line under the top bar says so (instead of Runner
going quiet), and clears once it reads normally again.

## Development

```sh
npm test        # parsing, setup and matching checks; no network, no real data
```

Tests run on every push (GitHub Actions, macOS and Linux). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Files

All in `data/` (gitignored): `runner.db` (SQLite: jobs, applications, locks, audit, log),
`Sent_History.md` (human-readable record of every email sent), `models/` (the local AI
model, about 90 MB), and `resume-cache/` (local extracted resume text and matching vectors,
reused until a resume file changes). The resume cache stays on your computer. CSV downloads:
`/export/applications.csv`, `/export/jobs.csv`, `/export/events.csv`, `/export/locks.csv`.

## Privacy

- Runner runs only on your Mac. Your resumes, `.env` (with your email app password) and its database never leave it,
  except the emails you approve, which go to the recruiter through your own mail provider.
- Matching uses a small AI model that runs on your Mac; job descriptions and resumes aren't sent to any AI service.
- Runner fetches public job pages from nvoids.com and, for updates, talks to GitHub. Nothing else.
- With Gmail, Runner reads your mail over IMAP, read-only, to find recruiters and where you told them you live. That
  includes the text of emails that match job words (see "Recruiters in your Gmail"). What it reads stays in the
  database on your Mac.
- Runner only listens on 127.0.0.1: it's reachable from this Mac, not the network or the internet.
- `.env`, `templates/email.txt`, `resume-lanes.json` and `data/` are gitignored: they're yours.

## Safety

- The dashboard listens on 127.0.0.1 only. It refuses requests that don't come from the page
  itself, so other websites in your browser can't approve emails.
- If the bot crashes mid-send, that email is marked *failed* with a note. Check Gmail's Sent
  folder before retrying.
- Keep `POLL_SECONDS` at 60 or more, and keep `DAILY_SEND_CAP` modest on a new Gmail account.
- To change what counts as AI/ML, what gets skipped, or what gets flagged, edit the lists at the
  top of `src/matching/filters.js`.

## "You told them you're in…"

Runner reads your own sent Gmail for lines like "I'm based in Dallas, TX" (quoted replies cut off): all of your past
mail on the first run, then twice a day at 8 AM and 7 PM (`TOLD_SWEEP_HOURS=8,19` in `.env`), plus every 30 min for
recruiters with an email waiting on you. Settings → "Where you told recruiters you live" shows the last run and has
Check Now. When a new draft for that recruiter
is for a job in a different city, the draft shows a warning with **Add "I'm currently based in Dallas, TX."** and
**Open That Email** (opens the exact email in Gmail). Said it on a call instead? Type the city in **You told them**
on the draft; that beats Gmail until you clear it. Remote jobs and jobs with no city never warn. Code: `src/mail/told.js`.

## Recruiters in your Gmail

With Gmail connected, Runner also reads your mail for recruiters you never emailed through it: people who wrote to
you, and people you wrote to yourself. It works in two steps:

1. Gmail's own search picks emails with any job word ("role", "rate", "C2C", "job description"…). From each, the
   sender or recipients are the candidate. Job-board alerts, no-reply senders, mailing lists, emails to more than
   five people, and any other address of yours (one that sends under your name) are dropped here.
2. **Runner then reads the text of each remaining email** and counts it only when the posting parser finds a role in
   it (the same reading a pasted job description gets), along with at least three details a job email carries: a
   rate, C2C or W2, a location, a duration, a visa, and so on. An email that only mentions an interview or a resume,
   or a role in passing, doesn't count.

Everything is read over IMAP, read-only, and stays in the database on your Mac; no AI service sees it. The first run
reads your whole history in the background, a few hundred emails at a time, picking up where it stopped if Runner
restarts. After that it reads only new mail, every 15 minutes, so nothing is counted twice. Recruiters who wrote to
you then get the same check a draft's recruiter gets, a few at a time: whether you're already talking, and their phone
from their signature. Code: `src/mail/recruiter-audit.js`.

## License

[MIT](LICENSE)
