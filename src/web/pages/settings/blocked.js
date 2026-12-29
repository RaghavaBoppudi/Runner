// Settings → Blocked: recruiters and companies Runner never emails.
import { db } from '../../../core/db.js';
import { footnote, group, row } from '../../components/settings-list.js';
import { EL, esc } from '../../html.js';
import { icon } from '../../icons.js';
import { smallButton } from './controls.js';

export function blockedPane() {
  const blocks = db.prepare(`SELECT * FROM vendor_blacklist ORDER BY term`).all();
  const audit = db.prepare(`SELECT * FROM audit ORDER BY id DESC LIMIT 100`).all();
  return group({
    title: 'Never email', aside: blocks.length || '',
    body: footnote('An address blocks one person. A domain blocks everyone there.')
      + `<div class="setting"><label class="visually-hidden" for="block-term">Block a domain, address or company</label><input type="text" id="block-term" class="grow" placeholder="Domain, address or company name">${smallButton('Block', 'addBlock', EL)}</div>`
      + blocks.map((b) => row({ lead: icon('block'), label: esc(b.term), control: smallButton('Unblock', 'unblock', b.id) })).join('')
      + `<details class="disclosure"><summary>Change history</summary>
        ${audit.map((r) => `<p class="audit-line">${esc(r.ts)} · ${esc(r.action)} · ${esc(String(r.detail).slice(0, 140))}</p>`).join('') || '<p class="muted">None.</p>'}</details>`,
  });
}
