// The searches Runner reads on Dice, and their address.

// Dice's OR search is unreliable, so each role is its own search. "AI/ML Engineer", "ML Engineer" and
// "Machine Learning Engineer" return the same results on Dice, so they share one. Boards links use this list too.
export const DICE_SEARCHES = [
  ['Machine Learning Engineer', 'Machine Learning Engineer'],
  ['AI Engineer', 'AI Engineer'],
  ['Agentic AI', 'Agentic AI'],
  ['Generative AI', 'Generative AI'],
  ['GenAI Engineer', 'GenAI Engineer'],
  ['LLM Engineer', 'LLM Engineer'],
  ['RAG / LangChain', 'RAG LangChain'],
  ['MLOps', 'MLOps'],
  ['NLP Engineer', 'NLP Engineer'],
];
// postedDate: ONE = last 24h, THREE = last 3 days (used while Recent listings only is on with a window over 24h).
export const diceSearchUrl = (q, page = 1, postedDate = 'ONE') => `https://www.dice.com/jobs?${new URLSearchParams({
  q, countryCode: 'US', 'filters.postedDate': postedDate, 'filters.employmentType': 'THIRD_PARTY', ...(page > 1 ? { page: String(page) } : {}) })}`;
