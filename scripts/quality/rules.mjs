import { builtinRules } from 'eslint/use-at-your-own-risk';

// The quality rules `npm run lint` checks. What the code already holds is recorded for each file in
// eslint-suppressions.json; one more in a file fails. See docs/quality/quality-check.md.

/** A file with more lines is too long. */
export const longestFile = 1000;

/** Every file with TypeScript or JavaScript. */
export const code = '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
const tests = [`**/*.{test,spec}.${code.slice(2)}`, `**/{test,tests}/**/${code}`];
const generated = ['**/*.d.{ts,mts}', '**/fixtures/owd-*/**'];

/** A rule that reports every node a selector finds, where `when` holds. */
const forbid = (message, selector, when = () => true) => ({
  meta: { type: 'suggestion', schema: [], messages: { found: message } },
  create: (context) => ({
    [selector]: (node) => {
      if (when(node, context.sourceCode)) context.report({ node, messageId: 'found' });
    },
  }),
});

/** A rule of ESLint that reports the whole function instead of its first line. */
const onWholeFunction = (rule) => ({
  meta: rule.meta,
  create: (context) =>
    rule.create(
      Object.create(context, {
        report: { value: (found) => context.report({ ...found, loc: found.node.loc }) },
      }),
    ),
});
const complexity = onWholeFunction(builtinRules.get('complexity'));
const functionLines = onWholeFunction(builtinRules.get('max-lines-per-function'));

const nothing = /^(\{\s*\}|undefined|null|false|void 0)$/;
const modifier = /^(skip|only|fixme|todo|fails?|skipIf|runIf)$/;
/** The names of `it.skip.each`, or none when it is no plain chain. */
const chain = (node) => {
  if (node.type === 'Identifier') return [node.name];
  const left = node.type === 'MemberExpression' && !node.computed ? chain(node.object) : [];
  return left.length ? [...left, node.property.name] : [];
};
const suppression = /^\s*(@ts-(ignore|expect-error|nocheck)|eslint-disable)/;

const plugin = {
  rules: {
    'complexity-20': complexity,
    'complexity-50': complexity,
    'complexity-100': complexity,
    'function-100-lines': functionLines,
    'function-200-lines': functionLines,
    'function-400-lines': functionLines,
    'double-cast': forbid(
      '`as unknown as` turns the type check off: narrow the value or fix its type.',
      "TSAsExpression > TSAsExpression.expression[typeAnnotation.type='TSUnknownKeyword']",
    ),
    'unchecked-json': forbid(
      'JSON.parse gives unknown data: check it before giving it a type.',
      "TSAsExpression > CallExpression[callee.object.name='JSON'][callee.property.name='parse']",
    ),
    'silent-catch': forbid(
      'This drops a failure in silence: report it, or say what it means.',
      "CallExpression[callee.property.name='catch'] > ArrowFunctionExpression:first-child",
      ({ body }, source) => nothing.test(source.getText(body)),
    ),
    'worker-start': forbid(
      'Start workers through @editor-platform/worker-jobs.',
      ":matches(NewExpression[callee.name='Worker'], NewExpression[callee.property.name='Worker'])",
    ),
    'test-skip': forbid(
      'This test does not run, or keeps the others from running.',
      ':matches(CallExpression, TaggedTemplateExpression) > MemberExpression',
      (node) => {
        const [root, ...rest] = chain(node);
        return /^(test|it|describe)$/.test(root) && rest.some((name) => modifier.test(name));
      },
    ),
    'fixed-wait': forbid(
      'Wait for what the test needs, not for a time.',
      "CallExpression[callee.property.name='waitForTimeout']",
    ),
    suppression: {
      meta: { type: 'suggestion', schema: [], messages: { found: 'A check is turned off here.' } },
      create: (context) => ({
        Program() {
          for (const comment of context.sourceCode.getAllComments())
            if (suppression.test(comment.value))
              context.report({ loc: comment.loc, messageId: 'found' });
        },
      }),
    },
  },
};

const on = (names) => Object.fromEntries(names.map((name) => [`quality/${name}`, 'error']));
export const qualityRules = [
  { plugins: { quality: plugin } },
  {
    files: [`**/${code}`],
    ignores: generated,
    rules: { 'max-lines': ['error', longestFile], ...on(['suppression']) },
  },
  {
    files: [`{apps,packages,examples,scripts}/**/${code}`],
    ignores: [...tests, ...generated],
    rules: {
      ...Object.fromEntries([20, 50, 100].map((n) => [`quality/complexity-${n}`, ['error', n]])),
      ...Object.fromEntries(
        [100, 200, 400].map((n) => [
          `quality/function-${n}-lines`,
          ['error', { max: n, IIFEs: true }],
        ]),
      ),
      ...on(['double-cast', 'unchecked-json', 'silent-catch', 'worker-start']),
    },
  },
  {
    files: tests,
    ignores: generated,
    rules: on(['test-skip', 'fixed-wait']),
  },
];
