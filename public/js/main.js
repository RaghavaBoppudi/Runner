// Behaviour shared by every dashboard page. Each page with behaviour of its own also loads public/js/pages/<page>.js.
import { register } from './core/actions.js';
import { pickActivityDay } from './ui/activity-heatmap.js';
import { applyAnyway, copyText, flip, openBoard, openDice, post, stopQueued, testSend } from './ui/common-actions.js';
import { refreshAll, rescanResumes, stopRematch } from './ui/refresh.js';
import './ui/data-sheet.js';
import './ui/filter.js';
import './ui/motion.js';
import './ui/navigation.js';
import './ui/palette.js';
import './ui/press.js';
import './ui/paste-sheet.js';
import './ui/theme.js';
import './ui/update-offer.js';

register({ applyAnyway, copyText, flip, openBoard, openDice, pickActivityDay, post, refreshAll, rescanResumes, stopQueued, stopRematch, testSend });
