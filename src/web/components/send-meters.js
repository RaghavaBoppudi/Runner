// Today and this week against the cap. Every email that went out, as a big number with a thin bar under it. Accent = sends
// that count toward the cap (nvoids and Dice; yellow past it), gray = manual (no cap), pale accent = approved and queued
// for today.
import { config } from '../../core/config.js';
import { db } from '../../core/db.js';
import { now, startOfWeek } from '../../core/time.js';
import { fmtN, ymd } from '../format.js';
import { esc } from '../html.js';

const SENT_BETWEEN = db.prepare(`
  SELECT COALESCE(SUM(j.source IS NOT 'manual'), 0) auto, COALESCE(SUM(j.source IS 'manual'), 0) manual
  FROM applications a JOIN jobs j ON j.id = a.job_id
  WHERE a.status = 'sent' AND a.sent_at >= ? AND a.sent_at < ?`);
const QUEUED_NOW = db.prepare(`
  SELECT COALESCE(SUM(j.source IS NOT 'manual'), 0) auto, COALESCE(SUM(j.source IS 'manual'), 0) manual
  FROM applications a JOIN jobs j ON j.id = a.job_id
  WHERE a.status = 'queued' AND (a.send_after IS NULL OR a.send_after <= ?)`);

function meter(label, sent, cap, queued) {
  const q = queued ? queued.auto + queued.manual : 0;
  const top = Math.max(cap, sent.auto + sent.manual + q, 1);
  const width = (x) => `${((100 * x) / top).toFixed(2)}%`;
  const over = sent.auto - cap;
  const fits = queued ? Math.min(queued.auto, Math.max(0, cap - sent.auto)) : 0;
  const notes = [
    over > 0 ? `<span class="text-warn">${fmtN(sent.auto)} of ${fmtN(cap)} cap, ${fmtN(over)} over</span>` : `${fmtN(sent.auto)} of ${fmtN(cap)} cap`,
    sent.manual ? `${fmtN(sent.manual)} manual (no cap)` : '',
    q ? (queued.auto > fits ? `${fmtN(q)} queued, ${fmtN(queued.auto - fits)} over the cap` : `${fmtN(q)} queued`) : '',
  ].filter(Boolean);
  const description = `${label}: ${sent.auto + sent.manual} sent (${sent.auto} of the ${cap} cap, ${sent.manual} manual, not capped), ${q} queued`;
  const capped = Math.min(sent.auto, cap);
  return `<div class="stat">
  <div class="stat__label">${label}</div>
  <div class="stat__value"><b>${fmtN(sent.auto + sent.manual)}</b><span>sent</span></div>
  <div class="meter" role="img" aria-label="${esc(description)}" title="${esc(description)}">
    <span class="meter__capped" style="width:${width(capped)}"></span>${over > 0 ? `<span class="meter__over" style="width:${width(over)}"></span>` : ''}<span class="meter__manual" style="width:${width(sent.manual)}"></span>${q ? `<span class="meter__queued" style="width:${width(q)}"></span>` : ''}
  </div>
  <div class="stat__note">${notes.join(' · ')}</div>
</div>`;
}

/** The day `n` days after d, as YYYY-MM-DD. */
const dayAfter = (d, n) => ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));

export function sendMeters() {
  const today = new Date();
  const monday = startOfWeek();
  const day = SENT_BETWEEN.get(ymd(today), dayAfter(today, 1));
  const week = SENT_BETWEEN.get(ymd(monday), dayAfter(monday, 7));
  return `<section class="card stats" id="send-meters" aria-label="Sends against the cap">${meter('Today', day, config.dailySendCap, QUEUED_NOW.get(now()))}${meter('This week', week, config.dailySendCap * 7, null)}</section>`;
}
