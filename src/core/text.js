// Small text helpers shared across modules.

/** The text with every RegExp metacharacter escaped, so it matches literally inside a pattern. */
export const escapeRegExp = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
