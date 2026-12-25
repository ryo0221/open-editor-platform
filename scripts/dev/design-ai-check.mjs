/* global console */
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { designAiConnection } from './design-ai-host.mjs';
import { designAiRequest } from './design-ai-prompts.mjs';

// Asks the configured design AI the tasks of a file and writes its answers as a recording
// (docs/autonomous-design/execution-design.md §6.2): the check of the service against a real
// model, kept apart from the tests, which call none. The recording can be replayed with
// DESIGN_AI_PROVIDER=recorded. Each call is billed by the provider.
//
//   DESIGN_AI_PROVIDER=anthropic DESIGN_AI_MODEL=<model> ANTHROPIC_API_KEY=... \
//     node scripts/dev/design-ai-check.mjs tasks.json answers.json
//
// tasks.json: [{ "task": "extract" | "propose", "input": {...} }, ...] (what the editor sends).
// scripts/dev/design-ai-check-tasks.json holds the bracket demo's: its requirement text, a
// second text with a material, and proposals after the measured generations of the demo.
const [tasksPath, outPath] = process.argv.slice(2);
if (!tasksPath || !outPath) {
  console.error('Usage: node scripts/dev/design-ai-check.mjs <tasks.json> <answers.json>');
  process.exit(2);
}
const { connection, reason } = await designAiConnection();
if (!connection) {
  console.error(`No design AI connection: ${reason}`);
  process.exit(1);
}
const tasks = JSON.parse(await readFile(tasksPath, 'utf8'));
const recording = {
  name: `${connection.provider}-${connection.model}`,
  kind: connection.kind,
  provider: connection.provider,
  model: connection.model,
  at: new Date().toISOString(),
  calls: [],
  extract: [],
  propose: [],
};
for (const { task, input } of tasks) {
  const request = designAiRequest(task, input);
  if (!request.ok) {
    recording.calls.push({ task, ok: false, code: `invalid-${request.reason}` });
    continue;
  }
  const started = Date.now();
  try {
    const output = await connection.complete({ ...request, task, input });
    // A proposal is replayed by the number of proposals made before it: it keeps that place.
    const at =
      task === 'propose' && Number.isInteger(input?.proposalsMade)
        ? input.proposalsMade
        : recording[task].length;
    while (recording[task].length < at) recording[task].push(null);
    recording[task][at] = output;
    recording.calls.push({ task, ok: true, ms: Date.now() - started });
  } catch (e) {
    // The provider's message stays out of the file: it can name the account.
    const code =
      typeof e?.code === 'string'
        ? e.code
        : typeof e?.status === 'number'
          ? `http-${e.status}`
          : 'error';
    recording.calls.push({ task, ok: false, code, ms: Date.now() - started });
  }
}
await writeFile(outPath, `${JSON.stringify(recording, null, 2)}\n`);
console.log(recording.calls.map((c) => `${c.task}: ${c.ok ? 'ok' : c.code}`).join('\n'));
process.exit(recording.calls.every((c) => c.ok) ? 0 : 1);
