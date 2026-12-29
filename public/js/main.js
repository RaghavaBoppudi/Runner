// Behaviour shared by every dashboard page. Each page with behaviour of its own also loads public/js/pages/<page>.js.
import { register } from './core/actions.js';
import { pickActivityDay } from './ui/activity-heatmap.js';
import { applyAnyway, copyText, openBoard, openDice, post, stopQueued, testSend } from './ui/common-actions.js';
import { scanGmail } from './ui/gmail-scan.js';
import { refreshAll, rescanResumes, stopRematch } from './ui/refresh.js';
import './ui/data-sheet.js';
import './ui/filter.js';
import './ui/motion.js';
import './ui/navigation.js';
import './ui/palette.js';
import './ui/panes.js';
import './ui/press.js';
import './ui/sidebar.js';
import './ui/paste-sheet.js';
import './ui/theme.js';

register({ applyAnyway, copyText, openBoard, openDice, pickActivityDay, post, refreshAll, rescanResumes, scanGmail, stopQueued, stopRematch, testSend });
