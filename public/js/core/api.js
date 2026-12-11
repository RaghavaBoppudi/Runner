// Talking to Runner's server. Every POST carries X-Runner: 1, which the server requires (src/web/guard.js): a page on
// another site cannot set that header without a CORS preflight, which the server never grants.

/** POST JSON and return the JSON reply. A network failure comes back as { ok: false, error } like any refusal. */
export async function post(url, data = {}, { signal } = {}) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Runner': '1' },
      body: JSON.stringify(data),
      signal,
    });
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    return { ok: false, error: `Could not reach Runner: ${error.message}` };
  }
}

/** GET JSON. Throws on a network failure or a non-JSON reply; callers decide what that means for them. */
export async function getJSON(url, { signal } = {}) {
  const response = await fetch(url, { signal, cache: 'no-store' });
  return response.json();
}
