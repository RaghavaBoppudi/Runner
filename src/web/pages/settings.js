// Settings: a page of panes (components/panes.js), one file each in settings/. Behaviour: public/js/pages/settings.js.
import { config } from '../../core/config.js';
import { panes } from '../components/panes.js';
import { action } from '../html.js';
import { blockedPane } from './settings/blocked.js';
import { dataPane } from './settings/data.js';
import { generalPane } from './settings/general.js';
import { mailPane } from './settings/mail.js';
import { resumesPane } from './settings/resumes.js';
import { sendingPane } from './settings/sending.js';
import { sourcesPane } from './settings/sources.js';

const list = () => [
  { id: 'general', label: 'General', icon: 'settings', body: generalPane() },
  { id: 'sending', label: 'Sending', icon: 'send', body: sendingPane() },
  { id: 'sources', label: 'Job sources', icon: 'boards', body: sourcesPane() },
  { id: 'resumes', label: 'Resumes', icon: 'file', body: resumesPane() },
  { id: 'mail', label: config.mail.name, icon: 'mail', body: mailPane() },
  { id: 'blocked', label: 'Blocked', icon: 'block', body: blockedPane() },
  { id: 'data', label: 'Data', icon: 'data', body: dataPane() },
];

export const settingsPage = () => `${panes({ title: 'Settings', list: list() })}
<div class="save-bar" id="save-bar" role="region" aria-label="Unsaved changes" hidden>
  <span class="save-bar__text" id="save-message" role="status"></span>
  <button type="button" class="btn btn--small" ${action('discardSettings')}>Discard</button>
  <button type="button" class="btn btn--small btn--primary" id="save-settings" ${action('saveSettings')}>Save</button>
</div>`;
