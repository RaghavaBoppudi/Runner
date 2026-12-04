# Runner

Runner watches [nvoids.com](https://nvoids.com) every minute for new AI/ML job postings. For each one it picks the
best-matching resume from your resume folder (Word or PDF) and writes an email to the recruiter with that resume
attached. **Nothing goes out until you approve it**, and you can have approved emails saved to your **Drafts** to send
yourself instead. Sending is paced like a person and re-checked against your rules first. Everything is logged.

Runner runs on your own Mac. Your resumes, your email login and everything it finds stay there: there is no Runner
server, account or tracking. See [Privacy](#privacy).

<p align="center"><img src="docs/screenshots/start-dark.png" width="49%" alt="Runner's Start screen at night"> <img src="docs/screenshots/start-light.png" width="49%" alt="Runner's Start screen by day"></p>

## Install

On a Mac with [Homebrew](https://brew.sh), in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/RaghavaBoppudi/Runner/main/install.sh | bash
```

It installs Git and Node if needed, downloads Runner to `~/Runner`, starts it in the background (and at every login)
and opens the setup page. Run it again any time to repair or update. By hand instead: `git clone`, `npm install`,
`npm start`, then open http://127.0.0.1:7892/setup.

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

The setup page (http://127.0.0.1:7892/setup, opened by the installer) asks for:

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
5. **Remote access** (optional): Runner at an address on your own domain, like `runner.yourdomain.com`, from your
   phone or anywhere, locked to your email. Give it a Cloudflare API token and it sets up the tunnel, the sign-in and
   the DNS record; then run `tools/runner-service.sh install`.

Runner starts in **Dry run**: everything runs except sending. Send yourself a test from Settings, then switch Dry run
off. Every other setting is in `.env` (see `env.example`). Setup only answers on this Mac, never remotely; to see it
again without changing anything, open `/setup/preview`.

## Dashboard

Three tabs, full width, so the screen is used for content:

| Tab | What's there |
|---|---|
| **Queue** | The drafts on the left (**New** in the last 10 min, **Needs attention**: held or failed, **Ready**, then **Queued** in sending order), the open email in the middle, its job description and match details on the right. It opens on the top draft; **Approve** or **Skip** moves straight to the next one, which is already loaded. A queued email can still be edited (it keeps its place) or pulled back. Keys: `j`/`k` move, `a` approve, `s` skip, `r` re-match, `x` select, `/` filter. |
| **Sent** | Everything sent, skipped, failed or expired on the left, searchable by anything in it; the one you pick on the right, exactly as it went out, with the attached resume to open or download. |
| **Settings** | Sending and watcher switches, Gmail, dry run, daily cap, test email, CC list, rescue, today's numbers, your data (resumes, Log, Postings, `Sent_History.md`, CSV exports), recruiters and their statuses, resume locks and the blocked list. |

**New draft from a JD:** paste a job description anywhere outside a text field (or press `n`, or **New**). The
screen shows the JD beside what Runner read from it (recruiter, role, location) and any duplicate before anything
is saved; fix a field if needed and press **⌘↩**. A duplicate never blocks: you can create it anyway, send it now,
resend the same resume, or replace the earlier one.

**⌘K** opens the command bar: go to any page, pause or resume sending and the watcher, scan, rescue, re-match,
send a test, export, switch theme, or search everything (emails, names, phone numbers, companies, job numbers).

The top bar shows what needs you (Gmail not connected, a failed check, failed sends, dry run), whether the watcher and
sending are on, the countdown to the next send and today's count.

Look: Archivo (bundled in `public/fonts` under the SIL Open Font License), cream and ink with one orange accent,
1px rules and no boxes (`public/runner.css`); light by default, the sun/moon button switches to dark. Page code is
in `public/app.js` (shared: actions, ⌘K, paste screen), `queue.js`, `sent.js` and `settings.js`; messages,
confirmations and drop-down menus are drawn by `public/dialogs.js` and `public/menus.js`.

The CC list can also be set in `.env` as `CC_EMAILS`. Once you save a list in Settings, that saved list takes precedence over `.env`; clear the field and save to remove all CC recipients.

## Running in the background and remote access

Runner runs as a background service on the Mac: it starts at login, restarts if it crashes, and restarts itself a few
seconds after any file in `src/`, `public/`, `templates/` or `.env` changes, so edits are live without a commit.

```sh
tools/runner-service.sh install     # once; again after moving the folder or changing Node
tools/runner-service.sh restart     # by hand, rarely needed
tools/runner-service.sh status | logs | uninstall
```

**Start / Stop** in the top bar runs or pauses the nvoids watcher and sending together. A restart the same day keeps
it as you left it; a new day always begins stopped, so nothing is read or sent until you press Start.

`https://runner.<your domain>` reaches it through Cloudflare Tunnel, behind Cloudflare Access. Runner also checks
Access's signed token on every request itself (`src/access.js`): anything that came through Cloudflare without a valid
token for this app, from an email in `ALLOWED_EMAILS`, is refused, pages and API alike. Gmail's app password stays in
`.env` on this Mac and never reaches a browser. The site works only while the Mac is awake.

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

**Match %** = the share of the JD's *weighted* skills that the resume also has (`src/matcher.js`, using the
~300-skill list in `src/vocab.js` ported from the Python mailer). A skill counts more when it's in the job
title (×2.5) or a "Required/Skills" section (×1.5); common ones (Python, SQL, "AI", "machine learning") count
half, and skills only under "Preferred" count a quarter. Related tools earn partial credit (PyTorch toward
TensorFlow), and "AWS or Azure" is satisfied by either. Terms missing from the vocabulary are also scored
when found in explicit skill/technology lists or clauses such as "experience with X"; those terms are
matched literally against each resume. nvoids' auto-generated `Keywords:` line and the recruiter's
signature are ignored. Low-fit scraped postings retain their ranking and missing-keyword details in
Postings (Settings → Data); older low-fit postings can be re-scored there with the current matcher.

The Review list keeps priority postings separate from standard ones; each group is sorted by the best
match across your resumes, with the selected resume shown alongside it.

**Which resume is attached** is set in **`resume-lanes.json`** (edits apply without a restart). It's yours and gitignored; until you make one, Runner uses the neutral `resume-lanes.example.json` (copy it to start). Among the
resumes within `margin` (8) points of the best score, one whose *lane* matches the job title wins; otherwise
your `default` folder (1) is kept; otherwise the top scorer, with near-ties going to the local AI model's
similarity. Each draft shows *why* its resume was picked.

## Drafts mode

With Drafts mode on (Settings, the Start screen, or `DELIVERY_MODE=drafts`), an approved email is built exactly as it
would be sent and saved to your mailbox's Drafts folder instead, over IMAP with the same app password. Open your
mail app, read it, and press Send yourself. Drafts count like sends for the daily cap and the repeat-email rules, and
show as "In your Drafts" in Sent.

## Keeping up to date

Settings → **Updates** checks GitHub every few hours. **Update** pulls the new version, installs any new packages and
restarts. If you've changed Runner's code yourself, it leaves updating to you (`git pull`).

If nvoids changes its pages and Runner can't read them, a red line under the top bar says so (instead of Runner
going quiet), and clears once it reads normally again.

## On your phone

Open your Runner address in Safari and choose Share → **Add to Home Screen**: it opens like an app. Settings →
**Notify me about new jobs** shows a notification when new drafts are ready, while Runner is open (on iPhone, from the
Home Screen app).

## Development

```sh
npm test        # parsing, setup, remote access and sign-in checks; no network, no real data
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
- Remote access is optional. When on, Cloudflare carries the traffic and checks the sign-in; Runner checks Cloudflare's
  signed token on every request as well.
- `.env`, `templates/email.txt`, `resume-lanes.json`, `.tunnel-token` and `data/` are gitignored: they're yours.

## Safety

- The dashboard listens on 127.0.0.1 only. It refuses requests that don't come from the page
  itself, so other websites in your browser can't approve emails.
- If the bot crashes mid-send, that email is marked *failed* with a note. Check Gmail's Sent
  folder before retrying.
- Keep `POLL_SECONDS` at 60 or more, and keep `DAILY_SEND_CAP` modest on a new Gmail account.
- To change what counts as AI/ML, what gets skipped, or what gets flagged, edit the lists at the
  top of `src/filters.js`.

## "You told them you're in…"

Runner reads your own sent Gmail for lines like "I'm based in Dallas, TX" (quoted replies cut off): all of your past
mail on the first run, then twice a day at 8 AM and 7 PM (`TOLD_SWEEP_HOURS=8,19` in `.env`), plus every 30 min for
recruiters with an email waiting on you. Settings → "Where you told recruiters you live" shows the last run and has
Check Now. When a new draft for that recruiter
is for a job in a different city, the draft shows a warning with **Add "I'm currently based in Dallas, TX."** and
**Open That Email** (opens the exact email in Gmail). Said it on a call instead? Type the city in **You told them**
on the draft; that beats Gmail until you clear it. Remote jobs and jobs with no city never warn. Code: `src/told.js`.

## License

[MIT](LICENSE)
