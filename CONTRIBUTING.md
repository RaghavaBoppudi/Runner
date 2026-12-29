# Contributing to Runner

Thanks for helping. Runner is small and opinionated; these notes keep it that way.

## Getting started

```sh
git clone https://github.com/RaghavaBoppudi/Runner.git && cd Runner
npm install
npm test
npm start            # then http://127.0.0.1:7892/setup; it starts in Dry run
```

Node 22.13 or newer. Runner is plain JavaScript (ES modules), Express, SQLite (`node:sqlite`) and no front-end
framework or build step: pages are drawn on the server as HTML, and small native ES modules in the browser add
behaviour.

## Where things are

```
src/
  index.js            entry: first-run setup if needed, then app.js
  app.js              starts the dashboard, the watchers and the mailer
  core/               config (the login from .env, fixed values), settings saved from the dashboard, the SQLite database,
                      the listings window, mail providers, dates (time.js), Send, Drafts or Dry run (delivery.js), file locations (paths.js), .env
  text/               reading facts out of free text: a role, a place, a phone number, who signed it; the lists of states and cities.
                      No database, no network
  sources/            where postings come from: nvoids/ and dice/ (parse.js reads a page's HTML, watcher.js fetches and
                      files it), manual.js (pasted JDs); fetch-page.js, site-health.js and paused.js are shared
  matching/           your resumes (resume-library.js, uploads.js), ranking them for a job (rank.js and what it uses:
                      jd-skills.js reads the skills a job asks for, phrases.js tells a skill from filler), and the skip filters
  recruiters/         what you've set for a recruiter: status, phone, resume lock, block; and who an address belongs to
  drafts/             from posting to draft (make-draft.js), its text (draft-text.js), the rules checked before a send (rules.js),
                      what a draft warns you about (notices.js), the same job again (same-job.js, repeats.js, open-reposts.js), and what
                      you do to one: approve, skip or a held one (actions.js), its resume (resume-choice.js), rematch.js
  mail/               the email you send: the template (compose.js, wording.js), the checks before it leaves (email-checks.js), Cc,
                      the send line (queue.js), the paced mailer, Sent history
  gmail/              what Runner reads from your Gmail, never writing to it: the connection (client.js), one email
                      (messages.js), running in the background (background.js, passes.js), the Scan Gmail button (scan.js), recruiters found in your mail,
                      told/ (where you told them you live), submissions/ (RTRs; its files are listed in store.js)
  setup/              the first-run setup page (loads core/config.js only after .env is written)
  web/
    server.js         Express app: security guard, static files, routes
    routes/           pages.js (HTML), api.js (JSON for the browser), exports.js (CSV)
    layout.js         the frame around every page (its sidebar is components/sidebar.js); document.js is <head> and the Content-Security-Policy
    pages/            one module per page; pages/settings/ has one per Settings pane, pages/boards/ the Dice jobs and searches
    components/       pieces shared by pages (the sidebar, the buttons beside a page's title, a draft, a notice, the activity heatmap…)
    html.js, format.js, queries.js, icons.js   escaping and action attributes, date/number formatting, counts
public/
  css/main.css        imports the partials into cascade layers: tokens, base, layout, components, pages, utilities
  js/main.js          shared behaviour, loaded on every page; js/pages/<page>.js adds a page's own
  js/queue/           the parts of the Drafts page
  js/core/            fetch helpers, the action registry, DOM helpers
  js/ui/              dialogs, ⌘K, the paste sheet, the drawer, motion, theme…
  images/runners/     the logo and app icons, one folder per runner (chosen in src/core/runner-art.js)
test/                 node:test, run with npm test
```

Imports point one way: `web/` uses everything, `sources/`, `drafts/`, `gmail/` and `mail/` use `recruiters/`,
`matching/` and `text/`, and `core/` uses nothing above it. No file imports in a circle. A file does one job; when one
needs a second section of helpers for something else, that is a new file.

Markup never carries inline script. A control names its action as data, `data-action='["approveCard", 12, "@el"]'`,
and the page's module registers `approveCard` (`public/js/core/actions.js`). The Content-Security-Policy allows
no other inline script than the one-line theme loader in `<head>`, by hash.

CSS: use the tokens in `public/css/tokens.css` (no raw colours or sizes in components), name classes
`block__element--modifier`, put state in attributes (`aria-selected`, `aria-current`, `hidden`) or `is-*` classes,
and add a component's styles to its own file under `components/` or `pages/`.

## Ground rules

- **Never send a real email while testing.** Keep Dry run on, or Drafts mode, and use your own address.
- **No personal data in the repo.** No real resumes, job postings, recruiter names, emails or phone numbers, in
  code, tests or fixtures. Test fixtures in `test/fixtures` are made up; keep it that way.
- **Privacy first.** Runner must keep working with nothing leaving the user's Mac except the emails they approve.
  Don't add analytics, remote logging or calls to outside services.
- **Calm UI.** Follow the existing look: one thing in focus, plain words, no status dots, Apple's spacing and type.
  Labels say what happens in the user's terms, not internal ones.
- **`.env` is for secrets only.** Something a person would change goes in `src/core/setting-defs.js` and on the
  Settings page, where nothing is saved until Save (`src/web/settings-form.js`); anything else is a fixed value in `src/core/config.js`.
- **Tests.** `npm test` must pass. Add a test with any change to parsing (`src/sources/nvoids/parse.js`) or setup. If nvoids
  changes its pages, update the parser *and* add a made-up fixture for the new layout.

## Pull requests

Small and focused, with a sentence on why. Screenshots for anything visual, in light and dark.

## Security

Found a way to make Runner send something it shouldn't? Please don't open a public issue; email the address on
the maintainer's GitHub profile instead.
