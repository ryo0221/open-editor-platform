import ts from 'typescript';
import { isTest } from './files.mjs';
import { parse } from './measure.mjs';

// Dependencies no file of a package names, and style classes no text of the product holds.
// Both only look for the name, wherever it stands: a used one is never called unused.

const isCode = (path) => /\.([mc]?[tj]s|[tj]sx)$/.test(path);
const isRecorded = (path) => /\/(experiments|frozen)\/|^examples\//.test(path);
const packageOf = (path) => /^(?:apps|packages)\/[^/]+\//.exec(path)?.[0] ?? '';

/**
 * Dependencies a package declares and never names. Peers are for its users, `@types` for tsc.
 * @param {Map<string, string>} files every file with its text: code, package.json and styles
 */
export function unusedDependencies(files) {
  const texts = Map.groupBy(
    [...files].filter(([path]) => !path.endsWith('package.json')),
    ([path]) => packageOf(path),
  );
  const unused = [];
  for (const [path, text] of files) {
    const dir = packageOf(path);
    if (path !== `${dir}package.json`) continue;
    const { dependencies, devDependencies, scripts = {} } = JSON.parse(text);
    const commands = Object.values(scripts).join('\n');
    // The root keeps the tools: a dependency of its own counts only when it runs in the product.
    const declared = { ...dependencies, ...(dir ? devDependencies : {}) };
    for (const name of Object.keys(declared)) {
      if (name.startsWith('@types/')) continue;
      const named = new RegExp(`['"\`(~]${name.replaceAll('.', '\\.')}(?![\\w-])`);
      const uses = (texts.get(dir) ?? []).some(([, each]) => named.test(each));
      if (!uses && !commands.includes(name.split('/').at(-1))) unused.push({ path, name });
    }
  }
  return unused;
}

/** The words of every string, template and text in the code, and the starts of built names. */
function wordsOf(files) {
  const words = new Set();
  const starts = new Set();
  const add = (text) => {
    for (const word of text.match(/[A-Za-z_][\w-]*/g) ?? [])
      (/-$/.test(word) ? starts : words).add(word);
  };
  const visit = (node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node))
      add(node.text);
    // `classes({ active: true })`
    if (node.name && ts.isIdentifier(node.name)) words.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  for (const [path, text] of files) {
    if (isTest(path) || isRecorded(path)) continue;
    if (path.endsWith('.html')) add(text);
    else if (isCode(path)) visit(parse(path, text));
  }
  return { words, starts: [...starts] };
}

/** Classes a library puts on the page. */
const foreign = /^(ProseMirror|selectedCell$|markedContent$)/;

/** Style classes that no element can have: nothing in the product's code spells them. */
export function unusedClasses(files) {
  const { words, starts } = wordsOf(files);
  const unused = [];
  for (const [path, text] of files) {
    if (!path.endsWith('.css') || isRecorded(path)) continue;
    const plain = text.replace(/\/\*[^]*?\*\//g, '');
    const names = [...plain.matchAll(/([^{};]*)\{/g)]
      .filter(([, selector]) => !selector.trim().startsWith('@'))
      .flatMap(([, selector]) => selector.match(/(?<=\.)-?[A-Za-z_][\w-]*/g) ?? []);
    for (const name of new Set(names))
      if (
        !words.has(name) &&
        !foreign.test(name) &&
        !starts.some((start) => name.startsWith(start))
      )
        unused.push({ path, name });
  }
  return unused;
}
