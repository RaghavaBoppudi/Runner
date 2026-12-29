// The runner in Runner's logo: a girl, a boy or a neutral one. It follows the pronouns you choose, unless you pick a
// runner yourself. No imports, so first-run setup can use it before Runner's config loads.

/** The pronoun menu: { value: label }. */
export const PRONOUNS = { '': 'Not set', she: 'She/her', he: 'He/him', they: 'They/them' };
/** The runner menu: { value: label }. */
export const RUNNERS = { auto: 'Match my pronouns', woman: 'Girl', man: 'Boy', neutral: 'Neutral' };

const BY_PRONOUN = { she: 'woman', he: 'man' };

/** Which drawing to show for these settings: 'woman', 'man' or 'neutral'. */
export const runnerKind = ({ pronouns = '', runner = 'auto' } = {}) => (runner === 'auto' ? BY_PRONOUN[pronouns] ?? 'neutral' : runner);

/** The address of one of its files, such as runner.svg or icon-192.png (public/images/runners/). */
export const runnerImage = (kind, file) => `/static/images/runners/${kind}/${file}`;
