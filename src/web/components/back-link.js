// Back, in place of the title in the toolbar of every page below a section: a chevron and the title of the page you came
// from. That page is read from the Referer header, so the label is right however you got here (Settings → a recruiter
// → an email → its resume). With no usable Referer (a bookmark), it falls back to the page's natural parent. In the
// browser, clicking it goes back in history when that is the same page, so the page keeps its scroll and open folds
// (public/js/ui/navigation.js).
import { config } from '../../core/config.js';
import { esc } from '../html.js';
import { icon } from '../icons.js';
import { recruiterName } from '../queries.js';
import { toolbar } from './toolbar.js';

const PAGE_TITLES = [
  [/^\/$/, () => 'Runner'],
  [/^\/queue$/, () => 'Drafts'],
  [/^\/sent$/, (url) => (url.searchParams.get('q') ? 'Results' : 'Sent')],
  [/^\/boards$/, () => 'Boards'],
  [/^\/recruiters$/, () => 'Recruiters'],
  [/^\/submissions$/, () => 'Submissions'],
  [/^\/settings$/, () => 'Settings'],
  [/^\/logs$/, () => 'Log'],
  [/^\/scraped$/, () => 'Postings'],
  [/^\/search$/, () => 'Search'],
  [/^\/history$/, () => 'Sent history'],
  [/^\/app\/\d+$/, () => 'Email'],
  [/^\/recruiter\/([^/]+)$/, (_url, m) => { const address = decodeURIComponent(m[1]); return recruiterName(address) || address; }],
];

/** referer: the request's Referer header; here: this page's path and query; parent: [href, label] fallback. */
export function backLink(referer, here, [href, label]) {
  try {
    const url = new URL(String(referer ?? ''));
    const local = ['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === Number(config.port);
    if (local && url.pathname + url.search !== here) {
      for (const [pattern, title] of PAGE_TITLES) {
        const m = pattern.exec(url.pathname);
        if (m) { href = url.pathname + url.search; label = title(url, m); break; }
      }
    }
  } catch { /* no Referer: the natural parent */ }
  if (label.length > 24) label = 'Back';
  const name = label === 'Back' ? 'the previous page' : label;
  return toolbar(`<nav class="back-nav" aria-label="Back"><a class="back-link" href="${esc(href)}" data-back aria-label="Back to ${esc(name)}">${icon('left')}<span>${esc(label)}</span></a></nav>`);
}
