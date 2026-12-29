// Reading and writing .env files, for first-run setup and for tidying an older .env. No Runner imports, so it can be tested on its own.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export const readEnv = (path) => { try { return parseEnv(readFileSync(path, 'utf8')); } catch { return {}; } };

/** The email login in an .env. GMAIL_USER / GMAIL_APP_PASSWORD are the names older installs used. */
export const LOGIN_NAMES = ['MAIL_USER', 'MAIL_APP_PASSWORD', 'GMAIL_USER', 'GMAIL_APP_PASSWORD'];
export const loginFrom = (env) => ({ user: env.MAIL_USER || env.GMAIL_USER || '', password: env.MAIL_APP_PASSWORD || env.GMAIL_APP_PASSWORD || '' });
/** An app password as mail servers want it: Google shows it as four groups of four. */
export const appPassword = (raw) => String(raw ?? '').replace(/\s+/g, '');

// .env values: plain when safe, otherwise quoted. Node's .env reader has no escapes except \n inside double quotes, so
// pick a quote the value doesn't contain: '…', then "…", then `…`. Line breaks need double quotes (written as \n).
export function envValue(v) {
  const s = String(v ?? '').replace(/\r/g, '');
  if (/^[^\s"'#\\`]*$/.test(s)) return s;
  if (s.includes('\n')) return `"${s.replace(/"/g, '\u201d').replace(/\n/g, '\\n')}"`;
  for (const q of ["'", '"', '`']) if (!s.includes(q)) return `${q}${s}${q}`;
  return `'${s.replace(/'/g, '\u2019')}'`;   // all three quote marks in one value: the apostrophe becomes ’
}

// Set KEY=value lines in an .env text: replace the first active line for each key, or append the ones it lacks.
export function setEnvLines(text, values) {
  const lines = text.split('\n');
  const missing = new Set(Object.keys(values));
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Z0-9_]+)=/.exec(lines[i]);
    if (m && missing.has(m[1])) {
      const old = lines[i].slice(m[0].length);
      lines[i] = `${m[1]}=${envValue(values[m[1]])}`;
      // The old value was a quoted value spread over several lines: drop its continuation lines too.
      if (/^"/.test(old) && !/^"(?:[^"\\]|\\.)*"/.test(old)) {
        let j = i + 1;
        while (j < lines.length && !/(^|[^\\])"\s*$/.test(lines[j])) j++;
        lines.splice(i + 1, Math.min(j, lines.length - 1) - i);
      }
      missing.delete(m[1]);
    }
  }
  for (const k of missing) lines.push(`${k}=${envValue(values[k])}`);
  return lines.join('\n').replace(/\n*$/, '\n');
}
