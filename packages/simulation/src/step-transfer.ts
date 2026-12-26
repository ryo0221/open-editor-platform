import { canonicalJson } from '@editor-platform/artifact-core';
import { rotateVector } from '@editor-platform/cad-core';
import type { SimulationRunner } from './run-panel';
import { reviewStepChange, type ChangePolicy } from '@editor-platform/simulation-core';
import { appliedAsAsked, casesOnFaces, caseRows, type LoadCase } from './load-cases';
import { stepChecks, type StepAnswer } from './step-series';
type Editor = ReturnType<NonNullable<SimulationRunner['stepConditions']>>;
type Pose = Editor['placement'];
const identity: Pose = { rotation: [0, 0, 0, 1], translation: [0, 0, 0] };
function world(pose: Pose, point: readonly number[], direction = false) {
  const { rotation: q, translation: t } = pose;
  requireTransfer(
    q.length === 4 &&
      Math.abs(Math.hypot(...q) - 1) < 1e-7 &&
      t.length === 3 &&
      t.every(Number.isFinite),
    'invalid placement',
  );
  const rotated = rotateVector([q[0]!, q[1]!, q[2]!, q[3]!], [point[0]!, point[1]!, point[2]!]);
  return rotated.map((x, i) => (direction ? x : x + t[i]!));
}
const signature = (pose: Pose, v: number[]) => [...world(pose, v), v[3]!];

function requireTransfer(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
type Fixed = Boundary & { kind: 'fixed'; dofs: 'xyz' };
type Boundary = { id: string; faces: readonly number[] };
type Loading = Boundary &
  ({ kind: 'pressure'; pressure: number } | { kind: 'cases'; cases: readonly LoadCase[] });
const same = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Live OCCT evidence only. Common placement or an exact symmetry of the destination,
 * one fully fixed region and one uniformly loaded plane. */
export function stepTransfer(
  data: unknown,
  policy: ChangePolicy,
  fixed: Fixed,
  load: Loading,
  placement: Pose = identity,
  destination: Pose = placement,
) {
  requireTransfer(
    fixed.kind === 'fixed' &&
      fixed.dofs === 'xyz' &&
      (load.kind === 'cases' || load.kind === 'pressure'),
    'unsupported condition',
  );
  return transfer(reviewStepChange(data, policy), fixed, load, placement, destination);
}
function checkSymmetry(
  review: ReturnType<typeof reviewStepChange>,
  placement: Pose,
  destination: Pose,
) {
  const { boundaries, regions } = review.evidence;
  requireTransfer(regions && boundaries?.after, 'missing solid boundaries');
  // Reuse the local proof only if the changed placement maps each oriented
  // protected rectangle onto itself, and permutes each edit set internally.
  // Integer half-turns and bounded integer vertices keep world() exact.
  const integer = (v: number) => Number.isSafeInteger(v) && Math.abs(v) <= 1e9;
  const faces = boundaries.after;
  requireTransfer(
    Object.keys(faces).length === regions.faceCounts[1] &&
      [placement, destination].every(
        (p) => p.rotation.every(Number.isInteger) && p.translation.every(integer),
      ),
    'unsupported relative placement',
  );
  const key = (pose: Pose, id: number) => {
    const f = faces[id];
    requireTransfer(
      f &&
        f.edges.length === 4 &&
        f.edges.every(
          (e) => e.length === 2 && e.every((p) => p.length === 3 && p.every(integer)),
        ) &&
        f.normal.length === 3 &&
        f.normal.every(integer) &&
        Math.hypot(...f.normal) === 1,
      'unsupported placement boundary',
    );
    const edges = f.edges.map((e) => e.map((p) => canonicalJson(world(pose, p))).sort());
    return canonicalJson([world(pose, f.normal, true), edges.map((e) => canonicalJson(e)).sort()]);
  };
  const groups = [
    ...regions.matches.flatMap((m) => m.after.map((i) => [i])),
    ...review.edits.map((e) => e.after),
  ];
  for (const group of groups) {
    const keys = (p: Pose) => group.map((i) => key(p, i)).sort();
    const original = keys(placement);
    requireTransfer(
      new Set(original).size === group.length &&
        canonicalJson(original) === canonicalJson(keys(destination)),
      'placement changes protected or permitted region',
    );
  }
}
function movedPatch(
  patch: { signature: number[]; normal: number[]; edges: number[][][] },
  carrierNormal: number[],
  placement: Pose,
  destination: Pose,
) {
  // Keep the patch fixed in world space. Each permitted rotation is its own inverse.

  const local = (v: number[]) => {
    requireTransfer(
      v.length === 3 && v.every((x) => Number.isSafeInteger(x) && Math.abs(x) <= 1e9),
      'unsupported patch coordinates',
    );
    const w = world(placement, v);
    return world(
      destination,
      w.map((x, i) => x - destination.translation[i]!),
      true,
    );
  };
  const edges = patch.edges.map((e) => e.map(local));
  const normal = world(destination, world(placement, patch.normal, true), true);
  requireTransfer(same(normal, carrierNormal), 'patch normal changed');
  const signature = [...local(patch.signature.slice(0, 3)), patch.signature[3]!];
  const lex = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
  for (const e of edges) e.sort(lex);
  edges.sort((a, b) => lex(a[0]!, b[0]!) || lex(a[1]!, b[1]!));
  return { ...patch, signature, edges, normal };
}

function transferredCases(load: Loading, normal: readonly number[], area: number) {
  const cases: readonly LoadCase[] =
    load.kind === 'pressure'
      ? [
          {
            id: load.id,
            label: load.id,
            force: [
              -normal[0]! * area * load.pressure,
              -normal[1]! * area * load.pressure,
              -normal[2]! * area * load.pressure,
            ],
            moment: [0, 0, 0],
          },
        ]
      : load.cases;
  requireTransfer(
    cases.length &&
      new Set(cases.map((c) => c.id)).size === cases.length &&
      cases.every(
        (c) =>
          c.id &&
          [c.force, c.moment].every((v) => v.length === 3 && v.every(Number.isFinite)) &&
          Math.hypot(...c.force, ...c.moment) > 0,
      ),
    'invalid load cases',
  );
  return cases;
}

function transfer(
  review: ReturnType<typeof reviewStepChange>,
  fixed: Fixed,
  load: Loading,
  placement: Pose,
  destination: Pose = placement,
) {
  requireTransfer(review.status === 'within', review.reason);
  const { regions, boundaries, inputs } = review.evidence;
  requireTransfer(regions && boundaries?.before && boundaries.after, 'missing solid boundaries');
  requireTransfer(
    fixed.id &&
      load.id &&
      fixed.id !== load.id &&
      fixed.faces.every((i) => !load.faces.includes(i)),
    'conflicting conditions',
  );
  function group(action: Boundary) {
    const source = new Set(action.faces);
    requireTransfer(
      source.size && source.size === action.faces.length,
      'missing or duplicate role',
    );
    const matches = regions!.matches.filter((m) => m.before.some((i) => source.has(i)));
    const ids = matches.flatMap((m) => m.before);
    const patch =
      action === load &&
      load.kind === 'pressure' &&
      source.size === 1 &&
      matches.length === 1 &&
      matches[0]!.kind === 'merge' &&
      ids.length > 1;
    requireTransfer(
      patch || (ids.length === source.size && ids.every((i) => source.has(i))),
      'partial or unprotected role',
    );
    function collect(side: 'before' | 'after') {
      const faces = (
        patch && side === 'before' ? action.faces : matches.flatMap((m) => m[side])
      ).map((id) => boundaries![side]![id]);
      requireTransfer(
        faces.every(
          (f) =>
            f?.signature.length === 4 &&
            f.edges.length >= 4 &&
            f.signature.every(Number.isFinite) &&
            f.signature[3]! > 0,
        ),
        'unsupported face',
      );
      const normal = faces[0]!.normal;
      const axis = normal.findIndex((v) => Math.abs(v) === 1);
      requireTransfer(
        axis >= 0 &&
          normal.length === 3 &&
          Math.hypot(...normal) === 1 &&
          faces.every(
            (f) => same(normal, f!.normal) && f!.signature[axis] === faces[0]!.signature[axis],
          ),
        'nonplanar region',
      );
      const area = faces.reduce((a, f) => a + f!.signature[3]!, 0);
      const centroid = [0, 1, 2].map(
        (i) => faces.reduce((a, f) => a + f!.signature[i]! * f!.signature[3]!, 0) / area,
      );
      return { normal, area, centroid, faces: faces.map((f) => f!.signature), boundaries: faces };
    }
    const before = collect('before'),
      after = collect('after');
    if (patch) {
      requireTransfer(
        after.faces.length === 1 &&
          before.area < after.area &&
          same(before.normal, after.normal) &&
          before.boundaries[0]!.edges.length === 4 &&
          after.boundaries[0]!.edges.length === 4,
        'unsupported pressure patch',
      );
      return { before, after: before, carrier: after.boundaries[0] };
    }
    requireTransfer(
      same(before.normal, after.normal) &&
        before.area === after.area &&
        same(before.centroid, after.centroid),
      'normal, area or lever arm changed',
    );
    return { before, after, carrier: undefined };
  }
  const support = group(fixed),
    loaded = group(load);
  if (canonicalJson(destination) !== canonicalJson(placement)) {
    checkSymmetry(review, placement, destination);
    if (loaded.carrier) {
      const moved = movedPatch(
        loaded.before.boundaries[0]!,
        loaded.carrier.normal,
        placement,
        destination,
      );
      loaded.after = { ...loaded.before, faces: [moved.signature], boundaries: [moved] };
    }
  }
  const { area } = loaded.before;
  const normal = world(placement, loaded.before.normal, true);
  const centroid = world(placement, loaded.before.centroid);
  const cases = transferredCases(load, normal, area);
  return {
    review,
    cases,
    stage(side: 'before' | 'after') {
      const pose = side === 'after' ? destination : placement;
      const a = support[side],
        b = loaded[side];
      const actions = [
        {
          id: fixed.id,
          kind: 'fixed',
          faces: a.faces.map((f) => signature(pose, f)),
          boundaries: a.boundaries,
        },
        {
          ...casesOnFaces(
            load.id,
            b.faces.map((f) => signature(pose, f)),
            cases,
          ),
          boundaries: b.boundaries,
          ...(side === 'after' && loaded.carrier && { pressureCarrier: loaded.carrier }),
        },
      ];
      const hash = inputs[side];
      return {
        hash,
        placement: pose,
        actions,
        check(answer: StepAnswer, tolerance: number) {
          requireTransfer(
            answer.hash === hash &&
              answer.mesh &&
              !answer.trials &&
              answer.deviation === 0 &&
              answer.mapping.length === 2 &&
              answer.mapping.every(
                (m, i) =>
                  m.owner === actions[i]!.id &&
                  m.faces.every((v) => Number.isSafeInteger(v) && v > 0) &&
                  m.faces.length === actions[i]!.faces.length,
              ) &&
              new Set(answer.mapping.flatMap((m) => m.faces)).size ===
                a.faces.length + b.faces.length,
            'mesh binding mismatch',
          );
          return caseRows<StepAnswer['cases'][number], StepAnswer>(answer, cases).map((row, i) => {
            const c = cases[i]!;
            const asked = appliedAsAsked(c, row, centroid);
            const reaction = row.reactionMoment;
            requireTransfer(
              reaction &&
                appliedAsAsked(
                  c,
                  { applied: row.reaction.map((x) => -x), appliedMoment: reaction.map((x) => -x) },
                  centroid,
                ),
              'unbalanced reaction',
            );
            const checks = stepChecks({ ...row, asked }, hash, 2, tolerance);
            requireTransfer(
              checks.every((q) => q.pass),
              checks
                .filter((q) => !q.pass)
                .map((q) => q.name)
                .join(','),
            );
            const { trials: _trials, ...fields } = row;
            return { ...fields, asked };
          });
        },
      };
    },
  };
}

/** Resolve the original BRep selectors only on the current STEP revision.
 * No nearest-face fallback. The mesh adapter verifies every edge and normal. */
export function editorTransfer(
  data: unknown,
  policy: ChangePolicy,
  editor: Editor,
  extra: readonly Editor[] = [],
  destination: Pose = editor.placement,
) {
  const review = reviewStepChange(data, policy);
  const { evidence } = review;
  const faces = evidence.boundaries?.before;
  requireTransfer(
    faces && Object.keys(faces).length === evidence.regions?.faceCounts[0],
    '未確認の変更前面があります',
  );
  function resolve(v: readonly number[]) {
    const candidates = Object.entries(faces!).filter(([, f]) =>
      same(signature(editor.placement, f.signature), v),
    );
    requireTransfer(candidates.length === 1, '面の対応を一意に特定できません');
    return Number(candidates[0]![0]);
  }
  const fixed = editor.actions.filter((a) => a.kind === 'fixed');
  const loads = editor.actions.filter((a) => a.kind !== 'fixed');
  const load = loads[0];
  const ids = editor.actions.map((a) => a.id);
  requireTransfer(
    new Set(ids).size === ids.length && editor.actions.every((a) => a.id && a.faces.length),
    '条件IDまたは対象面が不正です',
  );
  requireTransfer(
    fixed.length &&
      load &&
      (loads.length === 1 ||
        (load.kind === 'pressure' &&
          loads.every((a) => a.kind === 'pressure' && a.value === load.value))),
    '異なる条件の統合はできません',
  );
  // All fixed actions are xyz. Uniform pressure is intensive, unlike total
  // force. Verify the union, never silently spread a partial selection.
  const groupId = (actions: Editor['actions']) =>
    actions.length === 1 ? actions[0]!.id : canonicalJson(actions.map((a) => a.id).sort());
  const target = { id: groupId(loads), faces: loads.flatMap((a) => a.faces.map(resolve)) };
  const more = extra.map((other) => {
    const support = other.actions.filter((a) => a.kind === 'fixed');
    const [next] = other.actions.filter((a) => a.kind !== 'fixed');
    requireTransfer(
      fixed.length === 1 &&
        other.actions.length === 2 &&
        support.length === 1 &&
        next?.kind === 'force' &&
        load.kind === 'force' &&
        canonicalJson([other.material, other.placement, support[0]!.faces, next.faces]) ===
          canonicalJson([editor.material, editor.placement, fixed[0]!.faces, load.faces]),
      '荷重ケースの材料・配置・固定面・面力領域が一致しません',
    );
    return { id: next.id, label: next.id, force: next.value, moment: [0, 0, 0] as const };
  });
  return transfer(
    review,
    {
      kind: 'fixed',
      dofs: 'xyz',
      id: groupId(fixed),
      faces: fixed.flatMap((a) => a.faces.map(resolve)),
    },
    load.kind === 'pressure'
      ? { ...target, kind: 'pressure', pressure: load.value }
      : {
          ...target,
          kind: 'cases',
          cases: [{ id: load.id, label: load.id, force: load.value, moment: [0, 0, 0] }, ...more],
        },
    editor.placement,
    destination,
  );
}
