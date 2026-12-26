import { posix } from 'node:path';
import ts from 'typescript';
import { isTest } from './files.mjs';
import { parse } from './measure.mjs';

// Declarations nothing reaches. The graph runs from each top-level declaration to the ones it
// names, across imports and re-exports, and is walked from the entry points; so what only unused
// code used is unused too. Names are matched without scopes: a local variable of the same name
// counts as a use. That way an unused one can be missed, but a used one is not called unused.

const { SyntaxKind: S } = ts;
const isCode = (path) => /\.([mc]?[tj]s|[tj]sx)$/.test(path) && !/\.d\.[mc]?ts$/.test(path);
/** Files that run by themselves: scripts, configurations, examples and recorded experiments. */
const runsAlone = (path) =>
  /\.([mc]?js|jsx)$|\.config\.\w+$|\.typecheck\.ts$|^(scripts|examples|docs)\/|\/(experiments|host-media|file-backed-storage|test-host)\//.test(
    path,
  );

/** Files and packages, and which file an import names. */
function workspace(files) {
  const packages = new Map();
  for (const [path, text] of files) {
    const dir = /^((?:packages|apps)\/[^/]+)\/package\.json$/.exec(path)?.[1];
    if (!dir) continue;
    const { name, exports, main } = JSON.parse(text);
    const entries = exports ?? main ?? './src/index.ts';
    packages.set(name, { dir, exports: typeof entries === 'string' ? { '.': entries } : entries });
  }
  const target = (value) => (typeof value === 'string' ? value : Object.values(value ?? {})[0]);
  const file = (path) => {
    const plain = path.replace(/\.[mc]?js$/, '');
    const names = [
      path,
      `${plain}.ts`,
      `${plain}.tsx`,
      `${plain}.mts`,
      `${path}.ts`,
      `${path}.tsx`,
    ];
    return [...names, `${path}.mjs`, `${path}/index.ts`, `${path}/index.tsx`].find(
      (name) => files.has(name) && isCode(name),
    );
  };
  const resolve = (from, name) => {
    const plain = name.replace(/\?.*$/, '');
    if (plain.startsWith('.')) return file(posix.join(posix.dirname(from), plain));
    const [scope, short, ...rest] = plain.split('/');
    const found = packages.get(`${scope}/${short}`);
    // Not a module name: a path from the root, as Vite and the tests write them.
    if (!found) return file(posix.normalize(plain.replace(/^\//, '')));
    const entry = target(found.exports[['.', ...rest].join('/')]);
    return entry && file(posix.join(found.dir, entry));
  };
  const published = [...packages.values()].flatMap(({ dir, exports }) =>
    Object.values(exports).map((value) => file(posix.join(dir, target(value) ?? ''))),
  );
  return { resolve, published: published.filter(Boolean) };
}

const boundNames = (name) =>
  ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) => (element.name ? boundNames(element.name) : []));
const has = (node, kind) => !!node.modifiers?.some((modifier) => modifier.kind === kind);

const assigns = (node) =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= S.FirstAssignment &&
  node.operatorToken.kind <= S.LastAssignment;
/**
 * Whether loading the module runs something in this declaration, as `const stop = listen(handler)`
 * does: it is in use then with all it names, even when nothing reads it.
 */
function runsOnLoad(node) {
  if (ts.isFunctionLike(node)) return false;
  if (ts.isPropertyDeclaration(node) && !has(node, S.StaticKeyword)) return false;
  return (
    ts.isCallExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    assigns(node) ||
    !!ts.forEachChild(node, runsOnLoad)
  );
}

/** A module's declarations, imports, exports and the code that runs when it loads. */
function readModule(path, text) {
  const source = parse(path, text);
  const module = {
    source,
    declared: new Map(),
    imported: new Map(),
    exported: new Map(),
    stars: [],
    loads: [],
    effects: [],
  };
  const list = (clause, into, from, name) => {
    for (const element of clause.elements)
      into.set(element.name.text, { from, name: name(element) });
  };
  const original = (element) => (element.propertyName ?? element.name).text;
  const readImport = ({ moduleSpecifier, importClause: clause }) => {
    const from = moduleSpecifier.text;
    module.loads.push(from);
    if (clause?.name) module.imported.set(clause.name.text, { from, name: 'default' });
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings))
      module.imported.set(bindings.name.text, { from, name: '*' });
    else if (bindings) list(bindings, module.imported, from, original);
  };
  const readExport = ({ moduleSpecifier, exportClause: clause }) => {
    const from = moduleSpecifier?.text;
    if (from) module.loads.push(from);
    if (!clause) module.stars.push(from);
    else if (ts.isNamespaceExport(clause))
      module.exported.set(clause.name.text, { from, name: '*' });
    else list(clause, module.exported, from, original);
  };
  const declare = (statement, name, node) => {
    module.declared.set(name, [...(module.declared.get(name) ?? []), node]);
    if (runsOnLoad(node)) module.effects.push(node);
    if (has(statement, S.ExportKeyword))
      module.exported.set(has(statement, S.DefaultKeyword) ? 'default' : name, { name });
  };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) readImport(statement);
    else if (ts.isExportDeclaration(statement)) readExport(statement);
    else if (ts.isVariableStatement(statement))
      for (const node of statement.declarationList.declarations)
        for (const name of boundNames(node.name)) declare(statement, name, node);
    else if (ts.isDeclarationStatement(statement) && (statement.name ?? statement.modifiers)) {
      // `declare module 'x'` and `declare global` change what is elsewhere.
      if (has(statement, S.DeclareKeyword) && ts.isModuleDeclaration(statement))
        module.effects.push(statement);
      else declare(statement, statement.name?.text ?? 'default', statement);
    } else module.effects.push(statement);
  }
  return module;
}

/** The names a node uses, and the modules it names in a string (workers, `import()`, mocks). */
function usesOf(node) {
  const names = new Set();
  const modules = new Set();
  const visit = (at) => {
    const parent = at.parent;
    const member =
      (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) &&
      parent.name === at;
    if (ts.isIdentifier(at) && !member) names.add(at.text);
    if (ts.isStringLiteralLike(at) && /^(\.{1,2}|\/?(packages|apps|tests)|@[\w-]+)\//.test(at.text))
      modules.add(at.text);
    ts.forEachChild(at, visit);
  };
  visit(node);
  return { names, modules };
}

/**
 * The declarations of product code that no entry point reaches.
 * @param {Map<string, string>} files every file with its text: code, package.json and HTML
 * @param {{tests?: boolean}} [options] `tests: false` also lists what only tests reach
 * @returns {{path: string, name: string, line: number, lines: number}[]}
 */
export function unusedDeclarations(files, { tests = true } = {}) {
  const { resolve, published } = workspace(files);
  const modules = new Map();
  for (const [path, text] of files) if (isCode(path)) modules.set(path, readModule(path, text));

  const exportsOf = (path, seen = new Set()) => {
    const module = modules.get(path);
    if (!module || seen.has(path)) return [];
    seen.add(path);
    const inherited = module.stars.flatMap((from) => exportsOf(resolve(path, from), seen));
    return [...new Set([...module.exported.keys(), ...inherited])];
  };
  /** Where `name` of a module is declared: `[path, name]` pairs. */
  const declarationsOf = (path, name, seen = new Set()) => {
    const module = modules.get(path);
    if (!module || seen.has(`${path}#${name}`)) return [];
    seen.add(`${path}#${name}`);
    if (name === '*')
      return exportsOf(path).flatMap((each) => declarationsOf(path, each, new Set(seen)));
    const found = module.exported.get(name);
    if (!found)
      return module.stars.flatMap((from) => declarationsOf(resolve(path, from), name, seen));
    if (found.from) return declarationsOf(resolve(path, found.from), found.name, seen);
    if (module.declared.has(found.name)) return [[path, found.name]];
    const link = module.imported.get(found.name);
    return link ? declarationsOf(resolve(path, link.from), link.name, seen) : [];
  };

  const live = new Set();
  const loaded = new Set();
  const work = [];
  const load = (path) => {
    if (!modules.has(path) || loaded.has(path)) return;
    loaded.add(path);
    const module = modules.get(path);
    for (const from of module.loads) load(resolve(path, from));
    for (const effect of module.effects) work.push([path, effect]);
  };
  const reach = ([path, name]) => {
    if (live.has(`${path}#${name}`)) return;
    live.add(`${path}#${name}`);
    load(path);
    for (const node of modules.get(path).declared.get(name)) work.push([path, node]);
  };
  const reachAll = (path) => {
    load(path);
    for (const found of declarationsOf(path, '*')) reach(found);
  };
  for (const path of modules.keys())
    if (runsAlone(path) ? tests || !isTest(path) : tests && isTest(path)) {
      reachAll(path);
      for (const name of modules.get(path).declared.keys()) reach([path, name]);
    }
  for (const path of published) reachAll(path);
  for (const [path, text] of files)
    if (path.endsWith('.html') && (tests || !isTest(path)))
      // Every script it names, in an attribute or an import. It may be served from its own folder
      // or from the root.
      for (const [src] of text.matchAll(/[^\s"'`=<>()]+\.[mc]?[tj]sx?\b/g))
        for (const from of [src.replace(/^\/?(?=[^./])/, './'), src]) reachAll(resolve(path, from));
  while (work.length) {
    const [path, node] = work.pop();
    const module = modules.get(path);
    const { names, modules: named } = usesOf(node);
    for (const name of names) {
      if (module.declared.has(name)) reach([path, name]);
      const link = module.imported.get(name);
      if (link)
        for (const found of declarationsOf(resolve(path, link.from), link.name)) reach(found);
    }
    for (const name of named) reachAll(resolve(path, name));
  }

  const unused = [];
  for (const [path, { source, declared }] of modules) {
    if (isTest(path) || runsAlone(path)) continue;
    for (const [name, nodes] of declared)
      if (!live.has(`${path}#${name}`))
        for (const node of nodes) {
          const whole = ts.isVariableDeclaration(node) ? node.parent.parent : node;
          const at = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
          const line = at(whole.getStart(source));
          unused.push({ path, name, line, lines: at(whole.end) - line + 1 });
        }
  }
  return unused;
}
