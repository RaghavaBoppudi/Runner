// Entry point.
//   node src/index.js          run everything (npm start)
//   node src/index.js --once   one poll, no dashboard, no sending (handy for testing)
// First run (no email login, or no name): the setup page at http://127.0.0.1:PORT/setup writes .env, your settings and
// your email template, then Runner starts in the same process. Runner's own modules read .env when first imported, so they're
// imported only after setup.
import { needsSetup, runSetup } from './setup/index.js';

if (needsSetup()) await runSetup();
await import('./app.js');
