import { createHeadless, contentHash, matchesPrepared } from '../../work/remote-host/sdk/index.js';
import { isolated } from './isolation.mjs';
import { hostRuntime } from './host-runtime.mjs';
export { bounded } from './host-runtime.mjs';
export async function createHost(options) {
  return hostRuntime({
    ...options,
    sdk: await createHeadless(options.inputs),
    contentHash,
    matchesPrepared,
    isolated,
  });
}
