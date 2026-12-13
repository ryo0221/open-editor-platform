import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import process from 'node:process';
import { checkVersions } from './versions.mjs';
import { build } from 'esbuild';
import ts from 'typescript';
const root = fileURLToPath(new URL('../../', import.meta.url));

// Copy the public data types verbatim. No workspace imports or command/adapter types
// should be needed in a consumer. The clean-install test checks the declaration closure.
function declarations(contract) {
  function types(path, names) {
    const file = ts.createSourceFile(
      path,
      readFileSync(join(root, path), 'utf8'),
      ts.ScriptTarget.Latest,
    );
    const wanted = new Set(names);
    const lines = [];
    for (const node of file.statements) {
      if (
        (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
        node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        (!names || wanted.delete(node.name.text))
      )
        lines.push(node.getText(file));
    }
    if (wanted.size) throw Error('Missing types in ' + path + ': ' + [...wanted].join(', '));
    return lines.join('\n');
  }

  return [
    'declare const OPERATIONS_CONTRACT: ' + JSON.stringify(contract) + ';',
    types('packages/extension-contract/src/index.ts', ['OperationSchema', 'OperationDeclaration']),
    types('packages/artifact-kinds/src/operations.ts', [
      'OperationRequest',
      'PreparedRecord',
      'PrepareRefusal',
    ]),
    types('packages/editor-core/src/proposal-review.ts', [
      'SemanticChange',
      'FallbackChange',
      'DomainDiff',
    ]),
    types('scripts/headless/api.ts'),
    ...['createHeadless', 'matchesPrepared', 'contentHash'].map(
      (name) => 'export declare const ' + name + ': HeadlessModule["' + name + '"];',
    ),
  ].join('\n');
}
export async function buildHeadless(output, previousCatalog) {
  const raw = readFileSync(join(root, 'docs/agent-operations-catalog.json'), 'utf8');
  const catalog = JSON.parse(raw);
  checkVersions(
    previousCatalog ? JSON.parse(readFileSync(previousCatalog, 'utf8')) : undefined,
    catalog,
  );
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['scripts/headless/index.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22.13',
    write: false,
    metafile: true,
    legalComments: 'inline',
  });
  const [entry] = Object.values(result.metafile.outputs);
  const inputs = Object.keys(entry.inputs);
  const forbidden = inputs.filter((file) =>
    /^(apps\/)|\.tsx$|^node_modules\/(react|react-dom)\//.test(file),
  );
  if (
    forbidden.length ||
    result.outputFiles.length !== 1 ||
    entry.imports.some((i) => !i.path.startsWith('node:'))
  )
    throw Error(
      'Non-headless dependencies: ' + JSON.stringify({ forbidden, imports: entry.imports }),
    );
  const code = result.outputFiles[0].text;
  const digest = createHash('sha256').update(code).digest('hex');
  const types = declarations(catalog.contract);
  const version = createHash('sha256')
    .update(JSON.stringify([digest, raw, types]))
    .digest('hex');
  const manifest = {
    name: '@editor-platform/headless',
    private: true,
    version: '0.1.0-dev.h' + version.slice(0, 16),
    type: 'module',
    engines: { node: '>=22.13.0' },
    exports: {
      '.': { types: './index.d.ts', import: './index.js' },
      './catalog.json': './catalog.json',
    },
  };

  mkdirSync(output);
  writeFileSync(join(output, 'index.js'), 'const OEP_BUILD="sha256:' + digest + '";\n' + code);
  writeFileSync(join(output, 'index.d.ts'), types);
  writeFileSync(join(output, 'catalog.json'), raw);
  writeFileSync(join(output, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { digest, inputs };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error('Pass a new directory for the local SDK');
  const { digest, inputs } = await buildHeadless(resolve(process.argv[2]), process.argv[3]);
  process.stdout.write(JSON.stringify({ digest, inputs }, null, 2) + '\n');
}
