# Contributing to Runner

Thanks for helping. Runner is small and opinionated; these notes keep it that way.

## Getting started

```sh
git clone https://github.com/RaghavaBoppudi/Runner.git && cd Runner
npm install
npm test
npm start            # then http://127.0.0.1:7892/setup; turn on Dry run before trying anything real
```

Node 22.13 or newer. Runner is plain JavaScript (ES modules), Express, SQLite (`node:sqlite`) and no front-end
framework: pages are drawn on the server in `src/ui.js`, and `public/*.js` adds behaviour.

## Ground rules

- **Never send a real email while testing.** Keep Dry run on, or Drafts mode, and use your own address.
- **No personal data in the repo.** No real resumes, job postings, recruiter names, emails or phone numbers, in
  code, tests or fixtures. Test fixtures in `test/fixtures` are made up; keep it that way.
- **Privacy first.** Runner must keep working with nothing leaving the user's Mac except the emails they approve.
  Don't add analytics, remote logging or calls to outside services.
- **Calm UI.** Follow the existing look: one thing in focus, plain words, no status dots, Apple's spacing and type.
  Labels say what happens in the user's terms, not internal ones.
- **Tests.** `npm test` must pass. Add a test with any change to parsing (`src/scraper.js`), setup, remote access or
  sign-in checks. If nvoids changes its pages, update the parser *and* add a made-up fixture for the new layout.

## Pull requests

Small and focused, with a sentence on why. Screenshots for anything visual, in light and dark.

## Security

Found a way past remote access, or to make Runner send something it shouldn't? Please don't open a public issue;
email the address on the maintainer's GitHub profile instead.
