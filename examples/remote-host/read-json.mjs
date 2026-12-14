import { Buffer } from 'node:buffer';
import { check, Failure } from './failure.mjs';

export async function readJson(req, contentType, limit = 96 * 1024) {
  check(/^application\/json(?:\s*;|$)/i.test(contentType ?? ''), 'json-required', 415);
  const chunks = [];
  let size = 0;
  for await (const piece of req) {
    size += piece.length;
    check(size <= limit, 'resource-limit:input', 413);
    chunks.push(piece);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // Reject deep nesting before schema validation and serialization.
    const visit = (v, depth) => {
      if (depth > 40) throw Error();
      if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw Error();
          visit(x, depth + 1);
        }
    };
    visit(data, 0);
    check(data && typeof data === 'object' && !Array.isArray(data), 'invalid-body');
    return data;
  } catch {
    throw new Failure('invalid-body');
  }
}
