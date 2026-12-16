import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canonical, serializable } from '@editor-platform/collaboration-core';

/**
 * Runs an external Editor's display code (docs/deliverable-display-design.md, "外部 Editor のプレビ
 * ューの隔離"): its review diff (`review`, from which OEP counts the change summary) and its preview
 * (`outline`, `image`). The code runs in a child process inside a WASM JavaScript engine with a
 * fresh, empty runtime per call: it sees only the JSON passed in, and has no network, environment,
 * files, Host objects or other content. Memory, stack and CPU are limited inside the engine; the
 * wall clock by killing the child. Every outcome is a value: nothing a module does throws here or
 * stops the Host.
 */

export const DISPLAY_ISOLATION_LIMITS: {
  readonly memoryBytes: number;
  readonly cpuMs: number;
  readonly wallMs: number;
  readonly inputBytes: number;
  readonly outputBytes: number;
  readonly sourceBytes: number;
  readonly queue: number;
} = Object.freeze({
  /** Heap of one call. */
  memoryBytes: 16 * 1024 * 1024,
  /** CPU time of one call. */
  cpuMs: 2_000,
  /** Wall clock of one call, including starting the engine; the child is killed after it. */
  wallMs: 10_000,
  /** The JSON passed in. */
  inputBytes: 4 * 1024 * 1024,
  /** The JSON a call returns. */
  outputBytes: 1_000_000,
  /** The module's source. */
  sourceBytes: 1024 * 1024,
  /** Calls waiting at once; more are refused as busy. */
  queue: 64,
});
export type DisplayIsolationLimits = typeof DISPLAY_ISOLATION_LIMITS;

export type IsolatedDisplayFunction = 'review' | 'outline' | 'image';
export type IsolatedFailure =
  | 'time-limit'
  | 'memory-limit'
  | 'threw'
  | 'invalid-input'
  | 'invalid-output'
  | 'output-too-large'
  | 'missing-function'
  | 'crashed'
  | 'busy'
  | 'revoked';
export type IsolatedResult =
  | Readonly<{ ok: true; value: unknown }>
  | Readonly<{ ok: false; reason: IsolatedFailure }>;

const FUNCTIONS: readonly IsolatedDisplayFunction[] = ['review', 'outline', 'image'];

let worker: ChildProcess | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let tail: Promise<unknown> = Promise.resolve();
let queued = 0;

const failure = (reason: IsolatedFailure): IsolatedResult => Object.freeze({ ok: false, reason });

function tighter(given: Partial<DisplayIsolationLimits> | undefined): DisplayIsolationLimits {
  const out = { ...DISPLAY_ISOLATION_LIMITS } as Record<keyof DisplayIsolationLimits, number>;
  for (const key of Object.keys(out) as (keyof DisplayIsolationLimits)[]) {
    const value = given?.[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      out[key] = Math.min(value, DISPLAY_ISOLATION_LIMITS[key]);
  }
  return out;
}

function dispatch(source: string, request: unknown, wallMs: number): Promise<IsolatedResult> {
  clearTimeout(idle);
  if (!worker?.connected) {
    worker = fork(fileURLToPath(new URL('./display-worker.mjs', import.meta.url)), [], {
      execArgv: [
        '--v8-pool-size=1',
        '--wasm-num-compilation-tasks=1',
        '--no-wasm-async-compilation',
        '--no-wasm-lazy-compilation',
        '--no-wasm-tier-up',
      ],
      // Nothing of the Host's environment reaches the child.
      env: { UV_THREADPOOL_SIZE: '1' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
  }
  const child = worker;
  return new Promise((resolve) => {
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', reply);
      child.off('exit', crashed);
      child.off('error', crashed);
    };
    const stop = (reason: IsolatedFailure) => {
      cleanup();
      if (worker === child) worker = undefined;
      child.kill('SIGKILL');
      resolve(failure(reason));
    };
    const crashed = () => stop('crashed');
    const reply = (msg: unknown) => {
      cleanup();
      const value = msg as { output?: unknown; code?: unknown } | null;
      if (value?.code === 'memory-limit' && worker === child) {
        // A runtime that ran out of memory may leave the engine unusable: start a new child.
        worker = undefined;
        child.kill('SIGKILL');
      } else {
        idle = setTimeout(() => {
          if (worker === child) {
            worker = undefined;
            child.disconnect();
          }
        }, 30_000);
        idle.unref();
      }
      if (typeof value?.code === 'string') {
        const code = value.code as IsolatedFailure;
        resolve(
          failure(
            (
              [
                'time-limit',
                'memory-limit',
                'threw',
                'invalid-output',
                'output-too-large',
                'missing-function',
              ] as const
            ).includes(code as never)
              ? code
              : 'threw',
          ),
        );
        return;
      }
      if (typeof value?.output !== 'string') return resolve(failure('invalid-output'));
      let parsed: unknown;
      try {
        parsed = JSON.parse(value.output);
      } catch {
        return resolve(failure('invalid-output'));
      }
      if (!serializable(parsed)) return resolve(failure('invalid-output'));
      resolve(Object.freeze({ ok: true, value: parsed }));
    };
    const timer = setTimeout(() => stop('time-limit'), wallMs);
    child.once('message', reply);
    child.once('exit', crashed);
    child.once('error', crashed);
    child.send({ source, request }, (err) => {
      if (err && worker === child) crashed();
    });
  });
}

/**
 * Call one display function of an external module (an ES module exporting `review(before, after)`,
 * `outline(content, locale)` and/or `image(content, inputs)`). `args` are copied as JSON. A Host
 * may tighten `limits`, never loosen them. `stillTrusted`, when given, is asked when the call
 * leaves the queue (just before the module starts) and again when it has finished (just before
 * the result is handed back): if the module is no longer trusted at either point, or the check
 * fails, the call does not start or its result is dropped, and the outcome is `revoked`.
 */
export function runIsolatedDisplay(
  source: string | Uint8Array,
  fn: IsolatedDisplayFunction,
  args: readonly unknown[],
  limits?: Partial<DisplayIsolationLimits>,
  stillTrusted?: () => boolean | Promise<boolean>,
): Promise<IsolatedResult> {
  const l = tighter(limits);
  let text: string;
  try {
    text =
      typeof source === 'string'
        ? source
        : new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    return Promise.resolve(failure('invalid-input'));
  }
  if (!FUNCTIONS.includes(fn)) return Promise.resolve(failure('missing-function'));
  if (new TextEncoder().encode(text).length > l.sourceBytes)
    return Promise.resolve(failure('invalid-input'));
  // Own a JSON copy now: what is checked here is exactly what the child receives, whatever the
  // caller does with its objects while the call waits in the queue.
  if (!serializable(args)) return Promise.resolve(failure('invalid-input'));
  let json: string;
  let copied: unknown[];
  try {
    json = canonical(args);
    // Parsing it back proves the copy is JSON (a sparse array, for one, is not).
    copied = JSON.parse(json) as unknown[];
  } catch {
    return Promise.resolve(failure('invalid-input'));
  }
  if (new TextEncoder().encode(json).length > l.inputBytes)
    return Promise.resolve(failure('invalid-input'));
  if (queued >= l.queue) return Promise.resolve(failure('busy'));
  const request = {
    fn,
    args: copied,
    limits: { memoryBytes: l.memoryBytes, cpuMs: l.cpuMs, outputBytes: l.outputBytes },
  };
  queued++;
  const trusted = async () => {
    if (!stillTrusted) return true;
    try {
      return (await stillTrusted()) === true;
    } catch {
      return false;
    }
  };
  const next = tail
    .then(async () => {
      if (!(await trusted())) return failure('revoked');
      const result = await dispatch(text, request, l.wallMs);
      return (await trusted()) ? result : failure('revoked');
    })
    .catch(() => failure('crashed'))
    .finally(() => {
      queued--;
    });
  tail = next;
  return next;
}
