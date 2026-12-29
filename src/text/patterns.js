// Small text helpers and the patterns for reading postings and emails, shared across modules.

/** The text with every RegExp metacharacter escaped, so it matches literally inside a pattern. */
export const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const HTML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
/** Text made safe to put inside HTML. */
export const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => HTML[c]);

/** One email address (no flags: safe for .test and a first .match). */
export const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
/** Every email address, for matchAll and String.match (both start from the beginning each time). */
export const EMAILS = new RegExp(EMAIL.source, 'gi');
/** Addresses that are never a recruiter's: job boards and placeholders. */
export const NOT_RECRUITER = /@(?:(?:[a-z0-9-]+\.)*(?:dice\.com|nvoids\.com)|example\.(?:com|org)|sentry\.io)$/i;

/** A sign-off line ("Thanks & Regards,", "Best regards"): the recruiter's signature starts below it. */
export const SIGN_OFF = /^\s*(?:thanks?(?:\s*(?:&|and)\s*regards?)?|(?:best|warm|kind)\s+regards|regards|thank\s+you|sincerely)\b[\s,.!:-]*$/i;
