import console from 'node:console';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { packageArea } from './e2e/areas.mjs';

// Package dependencies must not cross the core / office / engineering areas the wrong way (see
// docs/kind-registry-design.md, "境界の確認"), nor lead back to the package they start from.
//
//   node scripts/check-area-boundaries.mjs

/** Which areas each area may depend on. */
const allowed = {
  host: ['core', 'office', 'engineering'],
  core: ['core'],
  office: ['core', 'office'],
  engineering: ['core', 'engineering'],
};

/**
 * Crossings that exist today, each removed by the stage named next to it. A listed crossing
 * that no longer exists is reported too, so the list shrinks with the code.
 */
export const knownCrossings = [
  'extension-sample -> animation-core', // the sample extension shows an Animation surface
  'extension-sample -> animation-player',
  'slide -> character', // the shared H.264 writer at character/video
];

/** Packages that depend on each other today; #407 takes them apart. The list only shrinks too. */
export const knownCycles = [
  'document <-> document-export <-> office-export-ui <-> slide <-> slide-export',
];

// These public Host catalogues compose the two editor areas. Neither area may import them.
const hostCatalogues = ['collaboration-adapters', 'kind-catalog'];
const dependencyArea = (dir) => (hostCatalogues.includes(dir) ? 'host' : packageArea(dir));

/** The packages each package depends on, by directory name. */
function packageDependencies(root) {
  const scope = '@editor-platform/';
  const dependencies = new Map();
  for (const dir of readdirSync(join(root, 'packages')).sort()) {
    const file = join(root, 'packages', dir, 'package.json');
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    const names = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    const own = names.filter((name) => name.startsWith(scope)).sort();
    dependencies.set(
      dir,
      own.map((name) => name.slice(scope.length)),
    );
  }
  return dependencies;
}

/** Every dependency or peer dependency on another package here that leaves its area. */
export function areaCrossings(root) {
  return [...packageDependencies(root)].flatMap(([dir, dependencies]) => {
    const from = dependencyArea(dir);
    return dependencies
      .map((name) => ({ edge: `${dir} -> ${name}`, from, to: dependencyArea(name) }))
      .filter(({ to }) => !allowed[from].includes(to));
  });
}

/** The packages that reach each other, one sorted `a <-> b` list for each group (#407). */
export function packageCycles(root) {
  const dependencies = packageDependencies(root);
  const reachable = new Map(
    [...dependencies.keys()].map((dir) => {
      const found = new Set();
      const visit = (at) => {
        for (const next of dependencies.get(at) ?? [])
          if (!found.has(next)) {
            found.add(next);
            visit(next);
          }
      };
      visit(dir);
      return [dir, found];
    }),
  );
  const groups = [...reachable].map(([dir, found]) =>
    [...found].filter((other) => reachable.get(other)?.has(dir)).sort(),
  );
  return [...new Set(groups.filter(({ length }) => length).map((group) => group.join(' <-> ')))];
}

/** Host files that connect office kinds to engineering code (Estimate's CAD/BIM reading). */
export const hostConnectionFiles = ['app/estimate-bim.ts', 'estimate-bim.ts'];

const importPattern =
  /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+|\bexport\s+[^'";]*?\bfrom\s*)['"]([^'"]+)['"]/gm;

function sourceFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

/**
 * Imports from a Host's office kinds (`src/kinds/office.ts`, `src/kinds/office/**`) that reach
 * engineering code: an engineering package, the Host's engineering kinds, a Host directory or
 * top-level file named after an engineering package (`src/cad/`, `src/bim.tsx`), or a Host
 * connection file. Engineering connections
 * reach office kinds only as arguments (kinds/surfaces.ts).
 */
export function officeKindImports(root) {
  const found = [];
  const apps = join(root, 'apps');
  if (!existsSync(apps)) return found;
  for (const app of readdirSync(apps).sort()) {
    const src = join(apps, app, 'src');
    const kinds = join(src, 'kinds');
    const files = [
      ...(existsSync(join(kinds, 'office.ts')) ? [join(kinds, 'office.ts')] : []),
      ...sourceFiles(join(kinds, 'office')),
    ].sort();
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const [, specifier] of text.matchAll(importPattern)) {
        const name = relative(root, file).split(sep).join('/');
        if (specifier.startsWith('@editor-platform/')) {
          const pkg = specifier.slice('@editor-platform/'.length).split('/')[0];
          if (!allowed.office.includes(dependencyArea(pkg))) found.push(`${name} -> ${specifier}`);
          continue;
        }
        if (!specifier.startsWith('.')) continue;
        const target = relative(src, resolve(dirname(file), specifier))
          .split(sep)
          .join('/');
        const [top, next] = target.split('/');
        if (
          (top === 'kinds' && (next === 'engineering' || next === 'engineering.ts')) ||
          engineeringHostDir(next === undefined ? top.replace(/\.tsx?$/, '') : top) ||
          hostConnectionFiles.some((entry) => `${target}.ts` === entry || target === entry)
        )
          found.push(`${name} -> ${specifier}`);
      }
    }
  }
  return found;
}

function engineeringHostDir(name) {
  return !name.startsWith('.') && packageArea(name) === 'engineering';
}

/** New crossings and cycles, and listed ones that are gone. */
export function checkBoundaries(root, known = knownCrossings, cycles = knownCycles) {
  const found = areaCrossings(root);
  const groups = packageCycles(root);
  const edges = new Set(found.map((entry) => entry.edge));
  return {
    unexpected: found.filter((entry) => !known.includes(entry.edge)),
    cycles: groups.filter((group) => !cycles.includes(group)),
    resolved: [
      ...known.filter((edge) => !edges.has(edge)),
      ...cycles.filter((group) => !groups.includes(group)),
    ],
  };
}

function main() {
  const { unexpected, cycles, resolved } = checkBoundaries(process.cwd());
  const problems = [
    ...officeKindImports(process.cwd()).map(
      (edge) => `${edge}: office kinds must not import engineering code`,
    ),
    ...unexpected.map(({ edge, from, to }) => `${edge}: ${from} must not depend on ${to}`),
    ...cycles.map((group) => `${group}: packages must not depend on each other`),
    ...resolved.map((edge) => `${edge}: no longer there; remove it from the known list`),
  ];
  for (const problem of problems) console.error(problem);
  if (!problems.length) console.log('Area boundaries: ok');
  return problems.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main();
