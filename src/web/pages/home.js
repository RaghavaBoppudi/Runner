// Home: a greeting, five lanes, one for each section (home/lanes.js), the activity heatmap, and the runner
// in the bottom right corner. Everything fits on one screen of an ordinary window.
import { config } from '../../core/config.js';
import { runnerImage, runnerKind } from '../../core/runner-art.js';
import { activityHeatmap } from '../components/activity-heatmap.js';
import { greeting } from '../components/greeting.js';
import { newEmail } from '../components/toolbar.js';
import { esc } from '../html.js';
import { homeLanes } from './home/lanes.js';

export function homePage() {
  const words = greeting(config.senderName, new Date().getHours());
  return `<div class="home">
${newEmail()}
<h1 class="home__greeting" style="--letters:${words.length}">${esc(words)}</h1>
${homeLanes()}
${activityHeatmap()}
<img class="home__runner" src="${runnerImage(runnerKind(config), 'runner.svg')}" alt="" width="499" height="583">
</div>`;
}
