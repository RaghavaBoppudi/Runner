// The activity heatmap (src/web/components/activity-heatmap.js). Picking a day writes its count in the line below the
// grid and marks the square; a click anywhere else clears it. Every day's label is already on its button, so this
// never calls the server.
//
// The grid sits at the left edge of the page and grows rightward. Only once it is wider than the page does it scroll,
// and then it opens on the newest week.

function unpress(activity) {
  for (const day of activity.querySelectorAll('.activity__day[aria-pressed="true"]')) day.setAttribute('aria-pressed', 'false');
}

/** Action: a day was clicked. */
export function pickActivityDay(day) {
  const activity = day.closest('.activity');
  if (!activity) return;
  unpress(activity);
  day.setAttribute('aria-pressed', 'true');
  activity.classList.add('has-pick');
  activity.querySelector('.activity__detail').textContent = `${day.getAttribute('aria-label')}.`;
}

function clearPick(activity) {
  unpress(activity);
  activity.classList.remove('has-pick');
  activity.querySelector('.activity__detail').textContent = '';
}

document.addEventListener('click', (event) => {
  for (const activity of document.querySelectorAll('.activity.has-pick')) {
    if (!activity.contains(event.target)) clearPick(activity);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const activity of document.querySelectorAll('.activity.has-pick')) clearPick(activity);
});

for (const scroller of document.querySelectorAll('.activity__scroller')) {
  if (scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft = scroller.scrollWidth;
}
