import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.js';

const { titleReject, classify } = await load('matching/filters.js');
const { windowOn, setWindowOn, isOld, recentSql, windowCutoffMs } = await load('core/listing-window.js');
const { db } = await load('core/db.js');
const { fmtLocal } = await load('core/time.js');

test('title prefilter: drops non-AI titles before their page is read, keeps AI/ML ones', () => {
  assert.equal(titleReject('Senior AI/ML Engineer - Remote'), '');
  assert.equal(titleReject('Gen AI Developer'), '');
  assert.match(titleReject('Java Full Stack Developer'), /AI\/ML/);
  assert.match(titleReject('Hotlist of available consultants'), /consultants/);
});

test('title prefilter never drops a posting classify would keep', () => {
  for (const title of ['Machine Learning Engineer', 'LLM Engineer', 'Data Engineer', 'Salesforce Admin', 'Business Analyst']) {
    if (titleReject(title)) assert.equal(classify({ title, jd_text: 'LLM RAG PyTorch TensorFlow LangChain embeddings' }).keep, false, title);
  }
});

test('DevSecOps and data science titles are skipped, unless a data science title also names an AI/ML engineering role', () => {
  const jd_text = 'LLM RAG PyTorch TensorFlow LangChain embeddings';
  for (const title of ['Urgent role Lead DevSecOps Engineer - Agentic AI : Location Rocklin, CA ( onsite )', 'DevSecOps Lead Onshore FDE embedded',
    'Senior Data Scientist', 'AI Data Scientist || Weehawken, NJ', 'DATA SCIENTIST LEAD || Seattle, WA', 'Data Science Architect || REMOTE',
    'Data Scientist - Generative AI / Agentic AI: Phoenix, AZ', 'Lead Data Scientist (AI ML & Azure, GCP) - Atlanta, GA']) {
    assert.notEqual(titleReject(title), '', title);
    assert.equal(classify({ title, jd_text }).keep, false, title);
  }
  for (const title of ['Data Scientist / Machine Learning Engineer', 'Data Scientist Machine Learning Engineer', 'Data Scientist / AI Engineer',
    'Data Scientist/ AI/ML Engineer', 'AI Architect with Data Science Background', 'Hiring :AI/ML Engineer - Data Science & MLOps',
    'ALML engineer with data science', 'Sr AI / Data Science Engineer (Agentic Workflow)', 'Senior Cybersecurity Data Scientist / AI & ML Technical Lead']) {
    assert.equal(titleReject(title), '', title);
    assert.equal(classify({ title, jd_text }).keep, true, title);
  }
});

test('recent listings only: on by default, switchable, and hides older postings in SQL', () => {
  assert.equal(windowOn(), true);
  const old = new Date(Date.now() - 72 * 3_600_000).toISOString(), fresh = new Date(Date.now() - 3_600_000).toISOString();
  assert.equal(isOld(old), true);
  assert.equal(isOld(fresh), false);
  assert.equal(isOld(null), false);   // no posted time: never hidden
  const t = fmtLocal(new Date());
  db.prepare(`INSERT INTO jobs (id, url, title, posted_utc, status, scraped_at, updated_at) VALUES (9000001, 'u1', 'old', ?, 'new', ?, ?), (9000002, 'u2', 'fresh', ?, 'new', ?, ?), (9000003, 'u3', 'undated', NULL, 'new', ?, ?)`)
    .run(old, t, t, fresh, t, t, t, t);
  const visible = () => { const r = recentSql(); return db.prepare(`SELECT title FROM jobs WHERE id > 9000000 AND ${r.sql} ORDER BY id`).all(...r.params).map(x => x.title); };
  assert.deepEqual(visible(), ['fresh', 'undated']);
  setWindowOn(false);
  assert.equal(windowCutoffMs(), null);
  assert.equal(isOld(old), false);
  assert.deepEqual(visible(), ['old', 'fresh', 'undated']);
  setWindowOn(true);
});
