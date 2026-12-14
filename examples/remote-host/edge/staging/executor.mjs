import { Failure } from '../../failure.mjs';
// S1 never loads the job runtime in Workers. Only the local test bundle
// substitutes an isolated executor for execute(env, subject, job, signal).
export async function execute() {
  throw new Failure('executor-unavailable', 503);
}
