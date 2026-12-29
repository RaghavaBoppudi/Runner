// Settings → General: what signs your emails, the runner in the logo, and Light or Dark.
import { config } from '../../../core/config.js';
import { PRONOUNS, RUNNERS } from '../../../core/runner-art.js';
import { group, row } from '../../components/settings-list.js';
import { esc } from '../../html.js';
import { field, menu } from './controls.js';

export const generalPane = () => group({
  title: 'Your signature',
  body: field({ key: 'senderName', label: 'Name' })
    + field({ key: 'senderPhone', label: 'Phone', type: 'tel' })
    + field({ key: 'senderEmail', label: 'Email', type: 'email', detail: 'Leave empty to show the address you send from.', attrs: ` placeholder="${esc(config.mailUser)}"` })
    + field({ key: 'senderYears', label: 'Years of experience', detail: 'Fills “I bring 10+ years of…”.' })
    + field({ key: 'senderSignature', label: 'Extra line', type: 'lines', detail: 'Optional, for example your title.' }),
}) + group({
  title: 'Your runner',
  body: menu({ key: 'pronouns', label: 'Pronouns', choices: PRONOUNS, detail: 'Only choose your runner. They are never added to your emails.' })
    + menu({ key: 'runner', label: 'Runner', choices: RUNNERS, detail: 'The logo on every page, in the browser tab and on the app icon.' }),
}) + group({
  title: 'Appearance',
  body: row({
    label: 'Theme',
    control: `<fieldset class="segmented"><legend class="visually-hidden">Theme</legend>
        <label><input type="radio" name="theme" value="light" data-theme-choice><span>Light</span></label>
        <label><input type="radio" name="theme" value="dark" data-theme-choice><span>Dark</span></label></fieldset>`,
  }),
});
