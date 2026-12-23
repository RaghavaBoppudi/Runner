// The draft an action is for, and its job.
import { getApp, getJob } from '../core/db.js';

export const jobOf = (app) => getJob(app.job_id);

export function draftById(id) {
  const app = getApp(Number(id));
  if (!app) throw new Error('This email no longer exists.');
  return app;
}
