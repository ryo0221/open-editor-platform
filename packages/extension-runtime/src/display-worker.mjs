// Runs an external Editor's display code (change summary, review diff, preview) in a child that
// owns a WASM JavaScript engine. Every call gets an empty runtime: no network, no environment,
// no files, no Host objects, no other content than the JSON copied in. Limits are enforced inside
// the engine (memory, stack, CPU) and by the parent (wall clock, kill).
import { getQuickJS } from 'quickjs-emscripten';
import process from 'node:process';
import { Buffer } from 'node:buffer';

const engine = await getQuickJS();
const FUNCTIONS = new Set(['summarize', 'review', 'outline', 'image']);

// Compiled as the trusted driver in the engine; its only inputs are the module and copied JSON.
function call(api, request) {
  const fn = api[request.fn];
  if (typeof fn !== 'function') throw Error('missing-function');
  const args = request.args.map((value) => JSON.parse(JSON.stringify(value)));
  // A binary preview input crosses as base64 and is given to image() as bytes (a Uint8Array).
  if (request.fn === 'image' && args[1] && typeof args[1] === 'object') {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (const file of Object.values(args[1])) {
      if (!file || typeof file !== 'object' || typeof file.base64 !== 'string') continue;
      const text = file.base64.replace(/=+$/, '');
      const bytes = new Uint8Array(Math.floor((text.length * 3) / 4));
      let bits = 0;
      let value = 0;
      let at = 0;
      for (let i = 0; i < text.length; i++) {
        const digit = alphabet.indexOf(text[i]);
        if (digit < 0) throw Error('threw');
        value = (value << 6) | digit;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          bytes[at++] = (value >> bits) & 0xff;
        }
      }
      file.data = bytes;
      delete file.base64;
    }
  }
  const result = fn(...args);
  if (result && typeof result.then === 'function') throw Error('invalid-output');
  const text = JSON.stringify(result === undefined ? null : result);
  if (typeof text !== 'string') throw Error('invalid-output');
  return text;
}

function evaluate(source, request) {
  if (!FUNCTIONS.has(request.fn)) return { code: 'missing-function' };
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(request.limits.memoryBytes);
  runtime.setMaxStackSize(256 * 1024);
  const vm = runtime.newContext({
    intrinsics: {
      BaseObjects: true,
      TypedArrays: true,
      Promise: true,
      Eval: true,
      JSON: true,
      MapSet: true,
      RegExp: true,
      RegExpCompiler: true,
    },
  });
  const cpuLimit = request.limits.cpuMs * 1000;
  let started = (process.threadCpuUsage ?? process.cpuUsage)();
  let interrupted = false;
  const exhausted = () => {
    const cpu = (process.threadCpuUsage ?? process.cpuUsage)(started);
    if (cpu.user + cpu.system > cpuLimit) interrupted = true;
    return interrupted;
  };
  runtime.setInterruptHandler(exhausted);
  const take = (result) => {
    if (result.error) {
      const exception = vm.dump(result.error);
      result.error.dispose();
      if (interrupted) throw Error('time-limit');
      const message = String(exception?.message ?? exception ?? '');
      if (/out of memory/i.test(message)) throw Error('memory-limit');
      if (/stack overflow/i.test(message)) throw Error('memory-limit');
      if (message === 'missing-function' || message === 'invalid-output') throw Error(message);
      throw Error('threw');
    }
    return result.value;
  };
  try {
    take(
      vm.evalCode(`
    delete Math.random;
    for (const proto of [String.prototype, Array.prototype, Number.prototype, Object.prototype])
      for (const key of Object.getOwnPropertyNames(proto))
        if (key.includes('Locale')) delete proto[key];
    delete globalThis.eval;
    for (const fn of [function(){}, function*(){}, async function(){}, async function*(){}])
      delete Object.getPrototypeOf(fn).constructor;
    delete globalThis.Function;
  `),
    ).dispose();
    runtime.setModuleLoader((name) => {
      if (name !== 'display') throw Error('External module');
      return source;
    });
    const program = `import * as display from 'display'; export const output = (${call.toString()})(display,JSON.parse(${JSON.stringify(JSON.stringify(request))}));`;
    started = (process.threadCpuUsage ?? process.cpuUsage)();
    const api = take(vm.evalCode(program, 'call.mjs', { type: 'module' }));
    try {
      const value = vm.getProp(api, 'output');
      try {
        if (vm.typeof(value) !== 'string') throw Error('invalid-output');
        const output = vm.getString(value);
        if (exhausted()) throw Error('time-limit');
        if (Buffer.byteLength(output, 'utf8') > request.limits.outputBytes)
          throw Error('output-too-large');
        return { output };
      } finally {
        value.dispose();
      }
    } finally {
      api.dispose();
    }
  } catch (error) {
    const code = String(error?.message ?? '');
    return {
      code: [
        'time-limit',
        'memory-limit',
        'missing-function',
        'invalid-output',
        'output-too-large',
      ].includes(code)
        ? code
        : 'threw',
    };
  } finally {
    try {
      vm.dispose();
      runtime.dispose();
    } catch {
      // A runtime that ran out of memory may not free cleanly; the parent replaces the child.
    }
  }
}

process.on('message', ({ source, request }) => {
  let reply;
  try {
    reply = evaluate(source, request);
  } catch {
    reply = { code: 'threw' };
  }
  process.send(reply);
});
process.on('disconnect', () => process.exit(0));
