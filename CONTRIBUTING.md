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
  core/               config (the login from .env, fixed values), settings saved from the dashboard, the SQLite database, shared text patterns, self-update, the listings window
  sources/            where postings come from: nvoids (scraper), Dice, pasted JDs, and the pipeline that drafts them
  matching/           resume text, skill vocabulary, matching and the skip filters
  drafts/             the rules checked before a send, and the actions on drafts (approve, skip, re-match…)
  mail/               the email (role, place, template: compose.js), sending (send.js), Cc, Sent history,
                      mail providers, the paced mailer, and what Runner reads from Gmail
  setup/              the first-run setup page and .env writing (loads core/config.js only after .env is written)
  web/
    server.js         Express app: security guard, static files, routes
    routes/           pages.js (HTML), api.js (JSON for the browser), exports.js (CSV)
    layout.js         the frame around every page; document.js is <head> and the Content-Security-Policy
    pages/            one module per page
    components/       pieces shared by pages (a draft, a notice, the activity heatmap…)
    html.js, format.js, queries.js, icons.js   escaping and action attributes, date/number formatting, counts
public/
  css/main.css        imports the partials into cascade layers: tokens, base, layout, components, pages, utilities
  js/main.js          shared behaviour, loaded on every page; js/pages/<page>.js adds a page's own
  js/core/            fetch helpers, the action registry, DOM helpers
  js/ui/              dialogs, ⌘K, the paste sheet, the drawer, motion, theme…
  images/             icons and favicons
test/                 node:test, run with npm test
```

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
- **Tests.** `npm test` must pass. Add a test with any change to parsing (`src/sources/nvoids.js`) or setup. If nvoids
  changes its pages, update the parser *and* add a made-up fixture for the new layout.

## Pull requests

Small and focused, with a sentence on why. Screenshots for anything visual, in light and dark.

## Security

Found a way to make Runner send something it shouldn't? Please don't open a public issue; email the address on
the maintainer's GitHub profile instead.
