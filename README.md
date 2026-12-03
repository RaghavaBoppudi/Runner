# Runner

Watches [nvoids.com](https://nvoids.com) every minute for new AI/ML requirements. For each one it
picks the best resume from the Word files in your resume folder and drafts an email to the recruiter
with that resume attached. **Nothing is sent until you approve it.** Approved emails then go out
one at a time, paced like a person, after vendor rules are re-checked. Everything is logged.

## How it works

```
every 60s ─► nvoids listing ─► new job ids only ─► open each posting (recruiter email + full JD)
                                                     │
                     filters: skip W2/C2H-only, citizens/GC-only, no-H1B, clearance,
                     consultant hotlists & "resume of my consultant" posts, non-engineering
                     titles (BA/PM/QA/SAP/Salesforce…); keep only AI/ML roles (an AI/ML term
                     in the title, or MIN_AI_JD_TERMS AI/ML technologies in the JD); flag doubtful ones
                                                     │
              score every resume in Resumes AI\1, \2, … against the JD (local AI model +
              skill keywords; no data leaves your PC). Below MIN_MATCH_SCORE → no draft.
              A vendor LOCK overrides the pick.
                                                     │
                                                     ▼
                       Queue: New (posted < 10 min ago) · Needs attention · Ready
                       you can change the resume, To, subject or text → Approve → queue
                                                     │
                                                     ▼
       MAILER, one email at a time: re-check rules (lock → repost → same-day → weekly cap)
       → send via Gmail → log + Sent_History.md → wait 60–120 s (10–20 s for priority) → next
```

## Setup (one time)

1. **Gmail App Password.** In your Google Account, turn on 2-Step Verification, then open
   *Security → App passwords*, create one called "Runner", and copy the 16-character code.
2. Copy `.env.example` to `.env`. Fill in `GMAIL_USER`, `GMAIL_APP_PASSWORD` and `SENDER_NAME`.
   For your first day, set `DRY_RUN=true` so the bot does everything except send. After that,
   the **Dry run** switch in the top bar (or Settings, or ⌘K) turns it on and off without a restart;
   once you've used the switch, it overrides `DRY_RUN`.
3. Check **`templates/email.txt`** (the email format) and set `SENDER_PHONE`, `SENDER_EMAIL` and
   `SENDER_YEARS` in `.env` for the signature and the "I bring 10+ years…" line. Placeholders:
   `{title}` (the role as the JD names it, with any location cut off),
   `{greeting}`, `{client_part}` (" supporting Amex initiatives" when the JD names a client),
   `{experience_line}` and `{background_line}` (only skills/topics found in both the JD and the
   attached resume), `{closing}`, `{signature_block}`. Any email mentioning "nvoids", a job ID or the job's location is blocked,
   and only C2C and H1B are ever bold.
4. Run it:

   ```bash
   cd ~/Documents/Runner
   npm install
   npm start
   ```

5. Open **http://127.0.0.1:7892**, click **Test email to me**, and check your inbox. Then flip
   the **Dry run** switch in the top bar off.

The first check reads the newest page (about 100 postings), which takes about 3 minutes. After
that, each check only opens postings newer than the last one it saw.

## Dashboard

Three tabs, full width, so the screen is used for content:

| Tab | What's there |
|---|---|
| **Queue** | The drafts on the left (**New** in the last 10 min, **Needs attention**: held or failed, **Ready**, then **Queued** in sending order), the open email in the middle, its job description and match details on the right. It opens on the top draft; **Approve** or **Skip** moves straight to the next one, which is already loaded. A queued email can still be edited (it keeps its place) or pulled back. Keys: `j`/`k` move, `a` approve, `s` skip, `r` re-match, `x` select, `/` filter. |
| **Sent** | Everything sent, skipped, failed or expired on the left, searchable by anything in it; the one you pick on the right, exactly as it went out, with the attached resume to open or download. |
| **Settings** | Sending and watcher switches, Gmail, dry run, daily cap, test email, CC list, rescue, after-hours replies, today's numbers, your data (resumes, Log, Postings, `Sent_History.md`, CSV exports), recruiters and their statuses, resume locks and the blocked list. |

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

## After-hours replies

On weekday evenings Runner answers new email so recruiters know you got it. From **7 PM on your Mac's clock**
until the next **9 AM New York time** (EST or EDT, whichever applies), every new email in Gmail's **Primary** inbox gets
one reply in its thread, from `templates/autoreply.txt`:

> Hi Maya, Thanks for your email. I've received it and will get back to you by 9 AM ET with everything you've asked for.

The window starts by your Mac's time zone and ends by New York time, wherever you are. A window that opens on
Friday evening closes on Saturday at 9 AM ET; Saturday and Sunday evenings have none. The inbox is read every 2 minutes
over IMAP with the same app password. Nothing is marked as read.

A sender gets **one** reply per evening. No reply goes to: you or your CC list; the Blocked list; no-reply and system
senders; mailing lists and mass mail (anything with an unsubscribe header); bulk mail; calendar invites; other
auto-replies and bounces; or anyone you already wrote to yourself after their email arrived. Each reply is marked
`Auto-Submitted: auto-replied`, so other auto-responders don't answer it. At most 100 replies go out per evening.

Turn it on or off in **Status → After-hours replies**, which also lists the latest decisions and why each email was
or wasn't answered. It only works while Runner runs and the Mac is awake: a closed lid means no replies.
Set `AUTOREPLY_DRY_RUN=true` in `.env` to log what it would send without sending (`DRY_RUN` does this too).

| `.env` | Default | |
|---|---|---|
| `AUTOREPLY_START_HOUR` | `19` | Hour on this Mac's clock the window opens |
| `AUTOREPLY_END_HOUR` / `AUTOREPLY_END_TZ` | `9` / `America/New_York` | When it closes |
| `AUTOREPLY_DAYS` | `1-5` | Evenings it opens (0 = Sunday … 6 = Saturday) |
| `AUTOREPLY_PRIMARY_ONLY` | `true` | Skip Gmail's Promotions, Social, Updates and Forums tabs |
| `AUTOREPLY_MAX_PER_EVENING` | `100` | Safety limit |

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

The bot can't tell when a vendor submits you (only the after-hours replies read your inbox, and they don't track
submissions). Add the lock yourself when that happens.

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

**Which resume is attached** is set in **`resume-lanes.json`** (edits apply without a restart). Among the
resumes within `margin` (8) points of the best score, one whose *lane* matches the job title wins; otherwise
your `default` folder (1) is kept; otherwise the top scorer, with near-ties going to the local AI model's
similarity. Each draft shows *why* its resume was picked.

## Files

All in `data/` (gitignored): `runner.db` (SQLite: jobs, applications, locks, audit, log),
`Sent_History.md` (human-readable record of every email sent), `models/` (the local AI
model, about 90 MB), and `resume-cache/` (local extracted resume text and matching vectors,
reused until a resume file changes). The resume cache stays on your computer. CSV downloads:
`/export/applications.csv`, `/export/jobs.csv`, `/export/events.csv`, `/export/locks.csv`.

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
