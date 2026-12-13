// Only injected by the Miniflare test. The fake network cannot reach the Internet.
import { check } from '../../failure.mjs';
export async function execute(_, owner, job, signal) {
  const response = await globalThis.fetch('https://job.invalid/', {
    method: 'POST',
    body: JSON.stringify({ owner, job }),
    signal,
  });
  const value = await response.json();
  check(response.ok, value.error, response.status);
  return value;
}
