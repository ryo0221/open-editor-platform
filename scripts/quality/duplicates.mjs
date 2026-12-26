import { createHash } from 'node:crypto';
import ts from 'typescript';
import { isTest, isTypeScript } from './files.mjs';
import { functionName, lineOf, parse } from './measure.mjs';

const window = 60;
/** A shorter function body is a common phrase rather than a copy. */
const shortestCopy = 35;
const isCompared = (path) => isTypeScript(path) && !isTest(path) && !/fixture|example/i.test(path);

/**
 * How many of 10,000 tokens are inside a run of `window` tokens that occurs more than once, and the groups
 * of functions with the same body in different files.
 */
export function findDuplicates(files) {
  const ids = new Map();
  const idOf = (token) => ids.get(token) ?? (ids.set(token, ids.size + 1), ids.size);
  const seen = new Map();
  const sources = [];
  const bodies = new Map();
  let total = 0;
  for (const [path, text] of files) {
    if (!isCompared(path)) continue;
    const source = parse(path, text);
    const tokens = [];
    const collect = (node, into) => {
      if (node.kind === ts.SyntaxKind.ImportDeclaration) return;
      const start = into.length;
      const children = node.getChildren(source);
      if (children.length) for (const child of children) collect(child, into);
      else {
        const word = node.getText(source);
        if (word) into.push(idOf(word));
      }
      const isBody = node.parent && ts.isFunctionLike(node.parent) && node.parent.body === node;
      if (!isBody || into.length - start < shortestCopy) return;
      const hash = createHash('md5').update(into.slice(start).join(' ')).digest('hex');
      if (!bodies.has(hash)) bodies.set(hash, []);
      const owner = node.parent;
      bodies
        .get(hash)
        .push({ path, name: functionName(source, owner), line: lineOf(source, owner) });
    };
    collect(source, tokens);
    total += tokens.length;
    const own = { path, tokens, repeated: new Uint8Array(tokens.length) };
    sources.push(own);
    markRepeats(own, sources.length - 1, sources, seen);
  }
  const repeated = sources.reduce((sum, s) => sum + s.repeated.reduce((a, b) => a + b, 0), 0);
  const copies = [...bodies.values()].filter((g) => new Set(g.map((f) => f.path)).size > 1);
  return { per10000: total ? Math.round((10000 * repeated) / total) : 0, copies };
}

/** Marks the windows of `own` met before, here and where they were met first. */
function markRepeats(own, index, sources, seen) {
  const { tokens } = own;
  // A rolling hash: the first token's weight leaves as the next token enters.
  const base = 31;
  let weight = 1;
  for (let i = 1; i < window; i++) weight = Math.imul(weight, base);
  let hash = 0;
  for (let end = 0; end < tokens.length; end++) {
    if (end >= window) hash = (hash - Math.imul(tokens[end - window], weight)) | 0;
    hash = (Math.imul(hash, base) + tokens[end]) | 0;
    const start = end - window + 1;
    if (start < 0) continue;
    const first = seen.get(hash);
    if (first === undefined) {
      seen.set(hash, [index, start]);
      continue;
    }
    const other = sources[first[0]];
    if (other === own && start - first[1] < window) continue;
    let same = true;
    for (let k = 0; k < window && same; k++)
      same = other.tokens[first[1] + k] === tokens[start + k];
    if (!same) continue;
    own.repeated.fill(1, start, start + window);
    other.repeated.fill(1, first[1], first[1] + window);
  }
}
