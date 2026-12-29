// The words at the top of Home.

/** "Good morning, Raghava", by the first name in Settings and the hour (0–23), or "Hello, Runner" with no name set. */
export function greeting(name, hour) {
  const [first] = name.trim().split(/\s+/);
  if (!first) return 'Hello, Runner';
  const part = hour >= 5 && hour < 12 ? 'morning' : hour >= 12 && hour < 17 ? 'afternoon' : 'evening';
  return `Good ${part}, ${first}`;
}
