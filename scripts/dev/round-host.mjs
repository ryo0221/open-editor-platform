import { surfacePages } from './surface-pages.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../fem-mesher/round-auto.py', import.meta.url));
const liveScript = fileURLToPath(new URL('../fem-mesher/graded-live.py', import.meta.url));
const stepScript = fileURLToPath(new URL('../fem-mesher/study-step.py', import.meta.url));
const versionScript = fileURLToPath(new URL('../fem-mesher/solver_versions.py', import.meta.url));
const programs = fileURLToPath(new URL('../fem-mesher/', import.meta.url));

/** What a STEP study is solved with: both Python environments, our programs and the CAD model. */
export async function solverVersions(runSolver = execFile, control = true) {
  const ask = (python) =>
    new Promise((ok, fail) => {
      const child = runSolver(python, [versionScript], { timeout: 20000 }, (err, stdout) => {
        if (err) return fail(err);
        try {
          ok(JSON.parse(stdout));
        } catch (e) {
          fail(e);
        }
      });
      child?.stdin?.end?.();
    });
  const hash = createHash('sha256');
  const names = (await readdir(programs)).filter(
    (n) => n.endsWith('.py') && !n.startsWith('test_'),
  );
  for (const name of names.sort()) hash.update(name + '\0').update(await readFile(programs + name));
  const [cad, solver, model] = await Promise.all([
    ask(process.env.CAD_CONTROL_PYTHON || 'python3'),
    ask(process.env.CAD_GRADED_PYTHON || 'python3'),
    control ? readFile(join(process.env.CAD_CONTROL_DIR, 'cad.json')) : null,
  ]);
  return {
    cad,
    solver,
    programs: hash.digest('hex'),
    ...(model && { model: createHash('sha256').update(model).digest('hex') }),
  };
}

export function roundingHost(runSolver = execFile) {
  const pages = surfacePages();
  let active = 0;
  const handle = async (req, res, live = false) => {
    const inspection = ['wall', 'deviation', 'pair'].includes(live);
    const control = live === 'interface';
    const audit = live === 'audit';
    const variant = live === 'variant';
    const step = live === 'step' || live === 'versions' || audit || variant || inspection;
    if (step) res.setHeader('Cache-Control', 'no-store');
    const fail = (code, message) => {
      res.statusCode = code;
      res.end(JSON.stringify({ error: message }));
    };
    res.setHeader('Content-Type', 'application/json');
    if (
      req.method !== 'POST' ||
      req.headers['content-type'] !== 'application/json' ||
      !(process.env.SIMP_ROUND_ORIGIN
        ? req.headers.origin === process.env.SIMP_ROUND_ORIGIN
        : ['http', 'https'].some((p) => req.headers.origin === p + '://' + req.headers.host)) ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    )
      return fail(403, '計算元を確認できません');
    if (live === 'versions') {
      // Asked before anything is solved, and never in the way of a running solve.
      try {
        return res.end(JSON.stringify(await solverVersions(runSolver)));
      } catch {
        return fail(422, '解析器の版を確認できません');
      }
    }
    if (active >= 2) return fail(429, '別の計算が実行中です');
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (control ? 16000 : step ? 12000000 : live ? 256 : 1500000))
          return fail(413, '入力サイズ上限');
        chunks.push(chunk);
      }
      if (active >= 2) return fail(429, '別の計算が実行中です');

      const body = Buffer.concat(chunks);
      const request = live === 'step' || audit ? JSON.parse(body.toString('utf8')) : null;
      if (live === 'step' && request?.surfacePage) {
        const page = pages.get(request.surfacePage, request.page);
        if (!page) return fail(410, '詳細の保持期限切れ');
        return res.end(page);
      }
      const bulk = live === 'step' && request?.assembly?.bulkPhase;
      const sweep = bulk?.sweepMesh || bulk?.sweepSeries;
      const versions = live === 'pair' ? await solverVersions(runSolver, false) : null;
      if (
        versions &&
        (!versions.cad['cadquery-ocp'] || !versions.solver.ngsolve || !versions.solver.gmsh)
      )
        return fail(422, 'STEP解析環境の版を確認できません');
      if (versions && (active >= 2 || res.destroyed)) return fail(429, '別の計算が実行中です');
      const child = runSolver(
        variant || inspection || !live
          ? process.env.CAD_CONTROL_PYTHON || 'python3'
          : live
            ? process.env.CAD_GRADED_PYTHON || 'python3'
            : 'python3',
        control
          ? [
              fileURLToPath(new URL('../fem-mesher/interface-controls.py', import.meta.url)),
              '--stdin',
            ]
          : inspection
            ? [fileURLToPath(new URL(`../fem-mesher/${live}_study.py`, import.meta.url))]
            : variant
              ? [fileURLToPath(new URL('../fem-mesher/cad-variant.py', import.meta.url))]
              : audit
                ? [stepScript, '--audit-control']
                : [step ? stepScript : live ? liveScript : script],
        {
          timeout: sweep ? 1200000 : live ? 600000 : 90000,
          maxBuffer: live ? 45000000 : 12000000,
          env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
        },
        (err, stdout) => {
          active--;
          if (err && live)
            return fail(422, 'STEP、独立メッシュまたはNGSolveの計算を確認してください');
          if (err) return fail(422, 'CadQuery の環境、形状または計算上限を確認してください');
          try {
            if (versions) return res.end(JSON.stringify({ ...JSON.parse(stdout), versions }));
            res.end(request?.displaySurface ? pages.prepare(stdout) : stdout);
          } catch {
            return fail(422, '表示データの取得失敗');
          }
        },
      );
      active++;
      res.on('close', () => {
        if (!res.writableEnded) child.kill();
      });
      child.stdin.on('error', () => {
        /* execFile reports early exit */
      });
      child.stdin.end(body);
    } catch {
      fail(400, '入力を確認してください');
    }
  };
  const attach = (server) => {
    if (process.env.SIMP_ROUND_HOST === '1')
      server.middlewares.use('/__simp-round', (req, res) => handle(req, res));
    if (process.env.FEM_STEP_SERVICE === '1')
      server.middlewares.use('/__step-study', (req, res) => handle(req, res, 'step'));
    if (process.env.FEM_STEP_SERVICE === '1' && process.env.CAD_CONTROL_PYTHON)
      for (const path of ['wall', 'deviation', 'pair'])
        server.middlewares.use('/__cad-' + path, (req, res) => handle(req, res, path));
    if (process.env.CAD_CONTROL_DIR && process.env.FEM_STEP_SERVICE === '1') {
      for (const path of ['audit', 'variant', 'versions'])
        server.middlewares.use('/__cad-' + path, (req, res) => handle(req, res, path));
    }
    if (process.env.FEM_STEP_SERVICE === '1')
      server.middlewares.use('/__cad-interface', (req, res) => handle(req, res, 'interface'));
    if (process.env.CAD_GRADED_CASES)
      server.middlewares.use('/__graded-solve', (req, res) => handle(req, res, true));
  };
  return { name: 'simp-rounding', configureServer: attach, configurePreviewServer: attach };
}
