import { check } from '../../failure.mjs';
// Check narrower budgets first. Traffic already refused at the edge of one IP
// must never exhaust the issuer-wide allowance.
export async function admit(ip, consume) {
  for (const [label, max] of [
    ['ip:' + ip, 100],
    ['global', 600],
  ]) {
    check(await consume(label, max), 'too-many-attempts', 429);
  }
}
