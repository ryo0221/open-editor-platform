import console from 'node:console';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { classifySpecs, workspaceGraph } from './areas.mjs';
import { planCommands, planRun } from './affected.mjs';
import { runErrors, testStatuses } from './compare.mjs';
import { femMesherBuild } from '../fem-mesher/build.mjs';

// The nightly full browser run, in four groups that each fit in about 90 minutes on a
// 4-core cloud machine (measured 2026-11-22 on main 96878ab with --trace off; simulation and
// drawing sets moved from group 3 to group 2 on 2026-12-24 after group 3 hit the 2-hour cap; the
// bracket design-loop tests of simulation-playground moved on to groups 3 and 4 on 2026-12-26 after
// group 2 hit the cap in turn). The groups
// start at the same time on separate machines; each writes a Markdown summary.
//
//   node scripts/e2e/nightly.mjs <group> [--setup] [--previous <failures.txt>] [--out <dir>]
//     [--only <step,...>]
//
// --setup fetches the CAD kernel, the Netgen mesher, FontTools and the builds the group needs
// (a fresh clone).
// --previous names the failure list an earlier night wrote; the summary then lists the
// failures that are new and the ones that were fixed since.

/** Whole-car and watch tests: most of cad-playground's time (CR7 about 62 min, watch 52). */
export const cadCar = '\\(CR7[b-g]';
const cadPlayground = 'tests/e2e/cad-playground.spec.ts';

/**
 * simulation-playground's bracket design-loop tests (titles tagged `(#3xx` or `(AI Host)`): about
 * 31 of the file's 57 minutes alone on main fe952d2 (2026-12-26). They run beside the car and the
 * rest of cad-playground, split by issue number into two halves of about 16 minutes each.
 */
export const simulationDesign = '\\((#3\\d\\d|AI Host\\))';
/** The first half of the design loop: #300–#339 and the Host AI service (#304–#310). */
export const simulationDesignEarly = '\\((#3[0-3]\\d|AI Host\\))';
const simulationPlayground = 'tests/e2e/simulation-playground.spec.ts';

/** Suites whose specs live outside tests/e2e, each with its own server. */
export const packageSuites = [
  'animation-player',
  'animation',
  'animation-controlled',
  'geo-inspector',
  'extension-reference',
  'fiction-map-d2',
  'fiction-map-d3',
  'fiction-map-d4',
  'kpi-tree.embed',
  'research.embed',
  'bim',
  'pcb',
  'schematic',
  'ladder',
  'cosim',
  'drawing',
  'character',
  'cad',
];

/** Suites outside tests/e2e the nightly run leaves out, and why. */
export const skippedSuites = {
  scale: 'no specs in tests/scale',
  'scale.production': 'no specs in tests/scale',
  'react-ui-scale': 'needs the work/complete24 workload, not in a fresh clone',
  'react-ui-scale-output': 'needs the work/complete24 workload, not in a fresh clone',
};

/** The toolchain scripts/build-spatial-wasm.mjs builds with (`cargo +<version>`). */
const spatialToolchain = '1.90.0';

/** Vite builds a preview server serves; package previews build their own config. */
const productionBuilds = [
  [],
  ['--config', 'vite.artifact-host.config.ts'],
  ['--config', 'vite.animation-host.config.ts'],
  ['--config', 'vite.react-ui.config.ts'],
  ['--config', 'vite.fiction-map.config.ts'],
  ['--config', 'packages/animation-player/vite.config.ts'],
  ['--config', 'packages/animation/vite.config.ts'],
  ['--config', 'packages/animation/tests/controlled/vite.config.ts'],
  ['--config', 'packages/geo-inspector/vite.config.ts'],
  ['--config', 'apps/extension-reference/vite.config.ts'],
];

/**
 * The steps of each group. A step is one Playwright run: a suite plus arguments.
 * @param {string} root repository root
 * `builds` is true for every production build, 'main' for the main Vite build only.
 * `spatial` builds the optional spatial-index Wasm the spatial-wasm specs serve.
 * @returns {Record<string, {builds: boolean | 'main', spatial?: boolean, steps: {name: string, suite: string, args: string[]}[]}>}
 */
export function nightlyGroups(root) {
  const plan = planRun([], classifySpecs(root), workspaceGraph(root), { all: true });
  const named = planCommands(plan).named.map(({ suite, files }) => ({
    name: suite,
    suite,
    args: files,
  }));
  return {
    1: {
      // pr52 fixtures read dist/assets; spatial-wasm specs serve work/spatial-wasm/spatial.wasm.
      builds: 'main',
      spatial: true,
      steps: [
        { name: 'office', suite: 'office', args: [] },
        { name: 'engineering', suite: 'engineering', args: [] },
      ],
    },
    2: {
      builds: true,
      steps: [
        ...named,
        ...packageSuites.map((suite) => ({ name: suite, suite, args: [] })),
        {
          name: 'character-playground',
          suite: 'engineering-heavy',
          args: ['tests/e2e/character-playground.spec.ts'],
        },
        // In group 3 beside the car this step pushed the group past the 2-hour cap on a slow
        // night (12-22: 110 min, 12-23: stopped at 120 in CR5f-11); group 2 had about 55 min.
        // With the design loop it stopped group 2 at the cap on 12-25 (test 76 of 84), so the
        // design loop runs in groups 3 and 4 instead.
        {
          name: 'simulation-drawing',
          suite: 'engineering-heavy',
          args: [
            simulationPlayground,
            'tests/e2e/drawing-sets.spec.ts',
            '--grep-invert',
            simulationDesign,
          ],
        },
      ],
    },
    3: {
      builds: false,
      steps: [
        {
          name: 'cad-playground-car',
          suite: 'engineering-heavy',
          args: [cadPlayground, '--grep', cadCar],
        },
        {
          name: 'simulation-design-1',
          suite: 'engineering-heavy',
          args: [simulationPlayground, '--grep', simulationDesignEarly],
        },
      ],
    },
    4: {
      builds: false,
      steps: [
        {
          name: 'cad-playground-rest',
          suite: 'engineering-heavy',
          args: [cadPlayground, '--grep-invert', cadCar],
        },
        {
          name: 'simulation-design-2',
          suite: 'engineering-heavy',
          args: [
            simulationPlayground,
            '--grep',
            simulationDesign,
            '--grep-invert',
            simulationDesignEarly,
          ],
        },
      ],
    },
  };
}

/** Ports the suites' servers listen on, freed before and after each step. */
export function suitePorts(root) {
  const source = readFileSync(join(root, 'tests/playwright/suites.ts'), 'utf8');
  return [...new Set([...source.matchAll(/127\.0\.0\.1:(\d{4})/g)].map((match) => match[1]))];
}

/** Failure keys, passed keys and counts of one Playwright JSON report. */
export function summarizeReport(report) {
  const counts = { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  const failures = [];
  const passed = [];
  for (const [key, status] of testStatuses(report)) {
    counts[status] = (counts[status] ?? 0) + 1;
    if (status === 'unexpected') failures.push(key);
    // Only a test that ran and passed can count as fixed; a skipped one says nothing.
    if (status === 'expected' || status === 'flaky') passed.push(key);
  }
  return { counts, failures, passed, errors: runErrors(report) };
}

/** New and fixed failures against an earlier night's list (only passing tests are "fixed"). */
export function compareFailures(failures, previous, passed) {
  const before = new Set(previous);
  const now = new Set(failures);
  return {
    added: failures.filter((key) => !before.has(key)),
    fixed: previous.filter((key) => !now.has(key) && passed.has(key)),
  };
}

const sh = (command, args, options = {}) =>
  spawnSync(command, args, { stdio: 'inherit', ...options }).status ?? 1;

function freePorts(ports) {
  spawnSync('pkill', ['-f', 'node_modules/.bin/vite|scripts/[a-z-]*server\\.mjs|vite preview']);
  spawnSync('fuser', ['-k', ...ports.map((port) => `${port}/tcp`)], { stdio: 'ignore' });
}

/**
 * Why the fem-mesher dist (Netgen's volume mesher as Wasm) cannot be served, or undefined when
 * it holds the build scripts/fem-mesher/build.mjs pins. Without it the Playground's studies
 * cannot run in the browser (the Run study button stays disabled until the test times out).
 * @param {string} dist directory with fem-mesher.mjs and fem-mesher.wasm
 * @param {typeof femMesherBuild} [spec]
 * @returns {string | undefined}
 */
export function femMesherProblem(dist, spec = femMesherBuild) {
  const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  for (const [file, expected] of [
    [spec.js, spec.jsSha256],
    [spec.wasm, spec.wasmSha256],
  ]) {
    const path = join(dist, file);
    if (!existsSync(path)) return `${path} is missing`;
    if (sha256(path) !== expected) return `${path} is not the pinned build`;
  }
  return undefined;
}

/**
 * Where --setup copies the fem-mesher dist from. The build is not released yet; it sits in the
 * project's shared files under its hash (scripts/fem-mesher/README.md).
 */
export const femMesherSource = () =>
  process.env.FEM_MESHER_SOURCE ??
  `/mnt/project-files/kernels/fem-mesher-${femMesherBuild.wasmSha256.slice(0, 12)}`;

/** Copies the pinned fem-mesher dist into `dist` when it is not there yet. */
function fetchMesher(dist) {
  if (!femMesherProblem(dist)) return;
  const source = femMesherSource();
  if (femMesherProblem(source)) return;
  mkdirSync(dist, { recursive: true });
  for (const file of [femMesherBuild.js, femMesherBuild.wasm, 'NOTICE.txt'])
    if (existsSync(join(source, file))) cpSync(join(source, file), join(dist, file));
}

/** Whether CalculiX (`ccx`) answers with its version: the Playground's Host runs need it. */
const hasCalculix = () =>
  /Version \d/.test(spawnSync('ccx', ['-v'], { encoding: 'utf8' }).stdout ?? '');

/** Installs CalculiX from the distribution when it is missing (best effort, as root). */
function installCalculix() {
  if (hasCalculix()) return;
  const apt = (args) => sh('apt-get', args, { stdio: 'ignore' });
  if (apt(['install', '-y', '--no-install-recommends', 'calculix-ccx'])) {
    apt(['update', '-qq']);
    apt(['install', '-y', '--no-install-recommends', 'calculix-ccx']);
  }
}

/**
 * Installs Noto CJK when Japanese falls back to another font (best effort, as root). The Editors
 * name Noto Serif/Sans CJK JP; the fallback (WenQuanYi) has no vertical metrics, so vertical
 * writing stacks the glyphs with zero-height boxes and ruby counts as hidden.
 */
function installCjkFonts() {
  const has = spawnSync('fc-list', [':family=Noto Serif CJK JP'], { encoding: 'utf8' });
  if (has.status !== 0 || has.stdout.trim()) return;
  const apt = (args) => sh('apt-get', args, { stdio: 'ignore' });
  if (apt(['install', '-y', '--no-install-recommends', 'fonts-noto-cjk'])) {
    apt(['update', '-qq']);
    apt(['install', '-y', '--no-install-recommends', 'fonts-noto-cjk']);
  }
}

/** Prepares a fresh clone; returns the first failing command's status, or 0. */
function setup(root, group, kernel, mesher) {
  const at = { cwd: root };
  const steps = [];
  if (!existsSync(join(root, 'node_modules'))) steps.push(() => sh('npm', ['ci'], at));
  if (!existsSync(join(kernel, 'NOTICE.txt')))
    steps.push(() => sh('node', ['scripts/cad-kernel/fetch.mjs', kernel, '--source'], at));
  steps.push(() => (fetchMesher(mesher), 0));
  steps.push(() => (installCalculix(), 0));
  steps.push(() => (installCjkFonts(), 0));
  // Office specs and the production builds use the pinned Office fonts (no fallback font).
  steps.push(() =>
    sh('node', ['scripts/check-office-fonts.mjs'], { ...at, stdio: 'ignore' })
      ? sh('node', ['scripts/fetch-office-fonts.mjs'], at)
      : 0,
  );
  if (group.spatial && !existsSync(join(root, 'work/spatial-wasm/spatial.wasm'))) {
    // The crate pins its toolchain (rust-toolchain.toml); rustup fetches it with the Wasm target.
    steps.push(() =>
      sh('rustup', [
        'toolchain',
        'install',
        spatialToolchain,
        '--profile',
        'minimal',
        '--target',
        'wasm32-unknown-unknown',
      ]),
    );
    steps.push(() => sh('node', ['scripts/build-spatial-wasm.mjs'], at));
  }
  if (group.builds === 'main') {
    const env = { ...process.env, CAD_OCCT_DIST: kernel };
    steps.push(() => sh('npx', ['vite', 'build'], { ...at, env }));
  }
  if (group.builds === true) {
    // animation-2d builds its font fixture with the FontTools the Office evidence pins.
    steps.push(() => sh('python3', ['-m', 'pip', 'install', '--quiet', 'fonttools==4.61.1']));
    const env = { ...process.env, CAD_OCCT_DIST: kernel };
    for (const args of productionBuilds)
      steps.push(() => sh('npx', ['vite', 'build', ...args], { ...at, env }));
  }
  for (const step of steps) {
    const status = step();
    if (status) return status;
  }
  return 0;
}

function main(argv) {
  const value = (flag) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const root = process.cwd();
  if (!existsSync(join(root, 'tests/e2e'))) throw new Error('Run from the repository root.');
  const groups = nightlyGroups(root);
  const id = argv[0];
  const group = groups[id];
  if (!group) {
    console.error(`Usage: node scripts/e2e/nightly.mjs <${Object.keys(groups).join('|')}> ...`);
    return 2;
  }
  const out = resolve(value('--out') ?? 'work/e2e/nightly');
  mkdirSync(out, { recursive: true });
  const kernel = resolve(process.env.CAD_OCCT_DIST ?? 'work/cad-kernel');
  const mesher = resolve(process.env.FEM_MESHER_DIST ?? 'work/fem-mesher');
  const started = Date.now();
  const lines = [`## Nightly e2e group ${id}`, ''];
  if (argv.includes('--setup')) {
    const status = setup(root, group, kernel, mesher);
    lines.push(`Setup: ${status ? `failed (exit ${status})` : 'ok'}, ${minutes(started)} min`);
    if (status) return finish(out, id, lines, [], argv, new Set(), true);
  }
  // A study test without the mesher only waits for its timeout: say so above the results.
  const mesherProblem = femMesherProblem(mesher);
  const missing = [
    ...(mesherProblem
      ? [`Mesher: not served (${mesherProblem}); studies that run in the browser fail.`]
      : []),
    ...(hasCalculix() ? [] : ['CalculiX: `ccx` is not installed; Host runs are not offered.']),
  ];
  if (missing.length) lines.push(...(lines.length > 2 ? [''] : []), ...missing);
  // Each step stops after 100 minutes so a hung run cannot hold the group.
  const stepTimeout = Number(process.env.NIGHTLY_STEP_TIMEOUT ?? 6000);
  const ports = suitePorts(root);
  const failures = [];
  const passed = new Set();
  lines.push(
    ...(lines.length > 2 ? [''] : []),
    '| Step | Passed | Failed | Flaky | Skipped | Minutes |',
    '| --- | --- | --- | --- | --- | --- |',
  );
  const notes = [];
  const only = value('--only')?.split(',');
  for (const step of group.steps.filter((entry) => !only || only.includes(entry.name))) {
    freePorts(ports);
    const json = join(out, `${step.name}.json`);
    // A step that dies before reporting must not leave an earlier night's report behind.
    rmSync(json, { force: true });
    const stepStart = Date.now();
    const status = sh(
      'timeout',
      [
        String(stepTimeout),
        process.execPath,
        join(root, 'node_modules/@playwright/test/cli.js'),
        'test',
        '--trace',
        'off',
        '--reporter=list,json',
        ...step.args,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          // Without a UTF-8 locale Chromium drops files whose path is not ASCII (setInputFiles).
          LANG: process.env.LANG || 'C.UTF-8',
          E2E_SUITE: step.suite,
          CAD_OCCT_DIST: kernel,
          // Empty when unusable: the dev server refuses a dist that is not the pinned build.
          FEM_MESHER_DIST: mesherProblem ? '' : mesher,
          PLAYWRIGHT_JSON_OUTPUT_NAME: json,
        },
      },
    );
    freePorts(ports);
    const took = minutes(stepStart);
    if (!existsSync(json)) {
      lines.push(`| ${step.name} | – | – | – | – | ${took} |`);
      notes.push(`${step.name}: no report (exit ${status}${status === 124 ? ', timed out' : ''})`);
      continue;
    }
    const report = JSON.parse(readFileSync(json, 'utf8'));
    const summary = summarizeReport(report);
    for (const key of summary.passed) passed.add(key);
    const { expected, unexpected, flaky, skipped } = summary.counts;
    lines.push(`| ${step.name} | ${expected} | ${unexpected} | ${flaky} | ${skipped} | ${took} |`);
    if (status === 124) notes.push(`${step.name}: timed out after ${stepTimeout} s`);
    for (const error of summary.errors) notes.push(`${step.name}: ${error}`);
    failures.push(...summary.failures);
  }
  lines.push('', `Total: ${minutes(started)} min`);
  if (notes.length) lines.push('', '**Run problems**', ...notes.map((note) => `- ${note}`));
  return finish(out, id, lines, failures, argv, passed, notes.length > 0);
}

/** Writes the summary; exits 1 when the setup, a step or a test failed. */
function finish(out, id, lines, failures, argv, passed, problems) {
  const previousFile = argv.includes('--previous') ? argv[argv.indexOf('--previous') + 1] : '';
  if (previousFile && existsSync(previousFile)) {
    const previous = readFileSync(previousFile, 'utf8').split('\n').filter(Boolean);
    const { added, fixed } = compareFailures(failures, previous, passed);
    lines.push(
      '',
      `**New failures since the last night: ${added.length}**`,
      ...added.map((key) => `- ${key}`),
    );
    lines.push(
      '',
      `**Fixed since the last night: ${fixed.length}**`,
      ...fixed.map((key) => `- ${key}`),
    );
  }
  lines.push('', `<details><summary>All failures: ${failures.length}</summary>`, '');
  lines.push(...failures.map((key) => `- ${key}`), '', '</details>');
  writeFileSync(join(out, `failures-${id}.txt`), failures.map((key) => `${key}\n`).join(''));
  writeFileSync(join(out, `summary-${id}.md`), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  return problems || failures.length ? 1 : 0;
}

const minutes = (since) => Math.round((Date.now() - since) / 6000) / 10;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
