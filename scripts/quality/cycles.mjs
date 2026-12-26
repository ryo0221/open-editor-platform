import { posix } from 'node:path';
import ts from 'typescript';
import { isTest, isTypeScript } from './files.mjs';

const entryOf = (value) =>
  typeof value === 'string'
    ? value
    : value && entryOf(value.types ?? value.import ?? value.default ?? Object.values(value)[0]);

/** Which measured file an import names, or undefined for a package from outside. */
function resolver(files, manifests) {
  const find = (path) => {
    const bare = path.replace(/\.(m?js|jsx)$/, '');
    return [bare, `${bare}.ts`, `${bare}.tsx`, `${bare}/index.ts`, `${bare}/index.tsx`].find((p) =>
      files.has(p),
    );
  };
  return (from, name) => {
    if (name.startsWith('.')) return find(posix.join(posix.dirname(from), name));
    const own = name.split('/').slice(0, name.startsWith('@') ? 2 : 1);
    const manifest = manifests.get(own.join('/'));
    if (!manifest) return undefined;
    const path = `.${name.slice(own.join('/').length)}`;
    const { exports } = manifest;
    const entry =
      entryOf(typeof exports === 'string' && path === '.' ? exports : exports?.[path]) ??
      (path === '.' ? manifest.main : undefined);
    return entry && find(posix.join(manifest.dir, entry));
  };
}

/** The strongly connected groups of more than one node (Tarjan, without recursion). */
export function cyclesOf(graph) {
  const order = new Map();
  const low = new Map();
  const stack = [];
  const open = new Set();
  const groups = [];
  const enter = (node) => {
    order.set(node, order.size);
    low.set(node, order.get(node));
    stack.push(node);
    open.add(node);
    return { node, next: [...(graph.get(node) ?? [])], at: 0 };
  };
  for (const start of graph.keys()) {
    if (order.has(start)) continue;
    const work = [enter(start)];
    while (work.length) {
      const { node, next } = work.at(-1);
      const target = next[work.at(-1).at++];
      if (target !== undefined) {
        if (!order.has(target)) work.push(enter(target));
        else if (open.has(target)) low.set(node, Math.min(low.get(node), order.get(target)));
        continue;
      }
      work.pop();
      const parent = work.at(-1)?.node;
      if (parent !== undefined) low.set(parent, Math.min(low.get(parent), low.get(node)));
      if (low.get(node) !== order.get(node)) continue;
      const group = stack.splice(stack.indexOf(node));
      for (const member of group) open.delete(member);
      if (group.length > 1) groups.push(group.sort());
    }
  }
  return groups;
}

/** Whether an import or export names types alone, on the whole or one by one (`{ type A }`). */
function onlyTypes(node) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (!clause || clause.isTypeOnly) return !!clause;
  const { elements } = clause.namedBindings ?? clause.exportClause ?? {};
  return !clause.name && !!elements?.length && elements.every((element) => element.isTypeOnly);
}

/**
 * The cycles between product files (imports of types only are left out: they are gone at run
 * time) and between the packages those files belong to (every import counts there).
 */
export function findCycles(files, manifests) {
  const resolve = resolver(files, manifests);
  const fileGraph = new Map();
  // What the manifests declare, and what the sources reach without declaring it.
  const packageGraph = new Map();
  for (const manifest of manifests.values()) {
    const names = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    const dirs = names.flatMap((name) => manifests.get(name)?.dir ?? []);
    packageGraph.set(manifest.dir, new Set(dirs));
  }
  const owner = (path) => /^(apps|packages)\/[^/]+/.exec(path)?.[0];
  for (const [path, text] of files) {
    if (!isTypeScript(path) || isTest(path)) continue;
    const targets = new Set();
    fileGraph.set(path, targets);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
    const from = owner(path);
    if (from && !packageGraph.has(from)) packageGraph.set(from, new Set());
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      const target = node.moduleSpecifier && resolve(path, node.moduleSpecifier.text);
      if (!target) continue;
      if (!onlyTypes(node)) targets.add(target);
      const to = owner(target);
      if (from && to && to !== from) packageGraph.get(from).add(to);
    }
  }
  return { files: cyclesOf(fileGraph), packages: cyclesOf(packageGraph) };
}
