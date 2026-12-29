import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { readPhrase } = await load('matching/phrases.js');
const { matchOne } = await load('matching/matcher.js');
const { jdWeights, unlistedTerms } = await load('matching/jd-skills.js');

test('filler, durations and pieces of sentences are not skills', () => {
  for (const text of ['Overall IT Experience', '8+ years', 'Minimum 2 years', '1+ years hands-on', '3+ years production experience',
    'Practical implementation experience', 'Strong hands-on development', 'Understanding', 'and experience', 'with the ability', 'and', '10',
    'or similar frameworks', 'strong engineering background with', 'Key Responsibilities', 'a related field', 'Location: Tampa']) {
    assert.equal(readPhrase(text), null, text);
  }
});

test('a real skill is kept, without the words around it', () => {
  const skills = { 'and observability': 'observability', 'or Go': 'Go', '3+ years of Kafka Connect experience': 'Kafka Connect', 'platforms such as Playwright': 'Playwright',
    'Understanding of containerization': 'containerization', 'Infrastructure as Code': 'Infrastructure as Code', 'least privilege': 'least privilege',
    'event-driven architecture': 'event-driven architecture', 'software engineering': 'software engineering', '.NET Web APIs': '.NET Web APIs', R: 'R', grounding: 'grounding', DevSecOps: 'DevSecOps' };
  for (const [text, label] of Object.entries(skills)) assert.deepEqual(readPhrase(text), { kind: 'skill', label }, text);
});

test('business background is an industry, not a skill', () => {
  const industries = { 'in Life Insurance': 'Life Insurance', Annuities: 'Annuities', 'or Actuarial domains': 'Actuarial', 'of actuarial valuation': 'actuarial valuation', reserving: 'reserving', 'the healthcare domain': 'healthcare' };
  for (const [text, label] of Object.entries(industries)) assert.deepEqual(readPhrase(text), { kind: 'industry', label }, text);
});

test('filler and industries leave the match alone, whether or not the resume has them', () => {
  const jd = ['Required Skills:', '- Python, T-SQL, Playwright', '- 8+ years, 10, and', '- Experience in Life Insurance, Annuities, or Actuarial domains', '- Overall IT Experience'].join('\n');
  const { skills, industries } = unlistedTerms(jd);
  assert.deepEqual([...skills.values()].map((s) => s.label), ['Playwright']);
  assert.deepEqual(industries, ['Life Insurance', 'Annuities', 'Actuarial']);
  const weights = jdWeights('Engineer', jd);
  for (const [key, skill] of skills) weights.set(key, skill.weight);
  assert.equal(Math.round(matchOne(weights, new Map([['python', 1], ['sql', 1], ['t-sql', 1], ['unknown:playwright', 1]])).score), 100);
  assert.deepEqual(matchOne(weights, new Map([['python', 1]])).missing.map(([key]) => key).sort(), ['sql', 't-sql', 'unknown:playwright']);
});

test('from the middle of a sentence only names are taken', () => {
  const { skills } = unlistedTerms('Skills:\n- You will build agents that make usage visible to process owners and leaders across the whole company, with traces in OpenTelemetry, reuse, and decision speed for everyone');
  assert.ok(![...skills.values()].some((s) => /reuse|decision/.test(s.label)));
});
