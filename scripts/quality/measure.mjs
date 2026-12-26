import ts from 'typescript';
import { isTest, isTypeScript } from './files.mjs';

/** From these sizes on, a file or function counts as large. */
export const large = { fileLines: 1000, functionLines: 100, complexity: 20, highComplexity: 50 };

const { SyntaxKind: S } = ts;
const branches = new Set([
  S.IfStatement,
  S.ForStatement,
  S.ForOfStatement,
  S.ForInStatement,
  S.WhileStatement,
  S.DoStatement,
  S.CaseClause,
  S.CatchClause,
  S.ConditionalExpression,
]);
const types = new Set([
  S.InterfaceDeclaration,
  S.TypeAliasDeclaration,
  S.ClassDeclaration,
  S.EnumDeclaration,
]);
const shortCircuits = new Set([S.AmpersandAmpersandToken, S.BarBarToken, S.QuestionQuestionToken]);
const skips =
  /^(test|it|describe)(\.\w+)*\.(skip|only|fixme|todo|fails?)(\.\w+)*$|\.(skipIf|runIf)$/;
const suppression = /(\/\/|\/\*+)\s*(@ts-(ignore|expect-error|nocheck)|eslint-disable)/;
const emptyResult = /^(\{\s*\}|undefined|null|false|void 0)$/;

export const parse = (path, text) =>
  ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
export const lineOf = (source, node) =>
  source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
export const functionName = (source, node) =>
  node.name?.getText(source) ?? node.parent?.name?.getText?.(source) ?? '(anonymous)';
/** The names of what a function stands in: two classes may both have a `run`. */
function scopeOf(source, node) {
  const names = [];
  for (let at = node.parent; at; at = at.parent)
    if (
      ts.isClassLike(at) ||
      ts.isFunctionLike(at) ||
      ts.isVariableDeclaration(at) ||
      ts.isPropertyAssignment(at) ||
      ts.isPropertyDeclaration(at) ||
      ts.isModuleDeclaration(at)
    )
      names.unshift(functionName(source, at).slice(0, 50));
  return names.join('.');
}
export const lineCount = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

/**
 * What one file holds: its lines (their number, and as `rows`), its functions (lines and cyclomatic complexity, nested
 * functions counted on their own) and the places of each pattern, by metric name.
 */
export function measureFile(path, text) {
  const rows = text.split('\n');
  const result = { lines: lineCount(text), rows, functions: [], types: 0, sites: {} };
  rows.forEach((line, index) => {
    if (suppression.test(line)) (result.sites.suppressions ??= []).push(index + 1);
  });
  if (!isTypeScript(path)) return result;
  const source = parse(path, text);
  const test = isTest(path);
  const site = (metric, node) => (result.sites[metric] ??= []).push(lineOf(source, node));

  const visitCall = (node) => {
    const name = node.expression.getText(source);
    if (test && skips.test(name)) site('testSkips', node);
    if (test && /(^|\.)waitForTimeout$/.test(name)) site('fixedWaits', node);
    const handler = node.arguments[0];
    if (
      !test &&
      /\.catch$/.test(name) &&
      handler &&
      ts.isArrowFunction(handler) &&
      emptyResult.test(handler.body.getText(source))
    )
      site('silentCatches', node);
  };
  const visitProduct = (node) => {
    if (node.kind === S.AnyKeyword) site('anyTypes', node);
    if (ts.isNonNullExpression(node)) site('nonNullAssertions', node);
    if (ts.isAsExpression(node)) {
      const inner = node.expression;
      if (ts.isAsExpression(inner) && inner.type.kind === S.UnknownKeyword)
        site('doubleCasts', node);
      if (ts.isCallExpression(inner) && inner.expression.getText(source) === 'JSON.parse')
        site('uncheckedJson', node);
    }
    if (ts.isNewExpression(node) && /^(\w+\.)?Worker$/.test(node.expression.getText(source)))
      site('workerStarts', node);
  };
  const visit = (node, owner) => {
    let current = owner;
    if (ts.isFunctionLike(node) && node.body) {
      const line = lineOf(source, node);
      const end = source.getLineAndCharacterOfPosition(node.end).line + 1;
      const name = functionName(source, node).slice(0, 50);
      const scope = scopeOf(source, node);
      current = { path, name, scope, line, lines: end - line + 1, complexity: 1 };
      result.functions.push(current);
    }
    if (types.has(node.kind)) result.types++;
    if (current && branches.has(node.kind)) current.complexity++;
    if (current && ts.isBinaryExpression(node) && shortCircuits.has(node.operatorToken.kind))
      current.complexity++;
    if (ts.isCallExpression(node)) visitCall(node);
    if (test && ts.isTaggedTemplateExpression(node) && skips.test(node.tag.getText(source)))
      site('testSkips', node);
    if (!test) visitProduct(node);
    ts.forEachChild(node, (child) => visit(child, current));
  };
  visit(source, undefined);
  return result;
}

/** The metrics that count places in the code: every one of them may only go down. */
export const siteMetrics = [
  'anyTypes',
  'doubleCasts',
  'uncheckedJson',
  'silentCatches',
  'suppressions',
  'workerStarts',
  'testSkips',
  'fixedWaits',
];

/** The totals over measured files (path → measureFile's result). */
export function summarize(measured) {
  const entries = [...measured];
  const product = entries.filter(([path]) => !isTest(path) && isTypeScript(path));
  const functions = product.flatMap(([, file]) => file.functions);
  const count = (list, test) => list.filter(test).length;
  const sites = (metric) =>
    entries.reduce((sum, [, file]) => sum + (file.sites[metric]?.length ?? 0), 0);
  return {
    limits: {
      largeFiles: count(entries, ([, file]) => file.lines > large.fileLines),
      longFunctions: count(functions, (f) => f.lines > large.functionLines),
      complexFunctions: count(functions, (f) => f.complexity > large.complexity),
      highlyComplexFunctions: count(functions, (f) => f.complexity > large.highComplexity),
      ...Object.fromEntries(siteMetrics.map((metric) => [metric, sites(metric)])),
    },
    // Recorded to compare over time, never a reason to fail: numeric code needs many of them.
    trends: {
      productFiles: product.length,
      productLines: product.reduce((sum, [, file]) => sum + file.lines, 0),
      longestFunction: functions.reduce((max, f) => Math.max(max, f.lines), 0),
      nonNullAssertions: sites('nonNullAssertions'),
    },
  };
}
