import {
  immutableCommand,
  withCommandReads,
  type EditorCommand,
  type LocalCommandContext,
} from '@editor-platform/editor-core';
import type { CadDocument } from './model';
import {
  applyCadOperation,
  cadContentHash,
  type CadOperation,
  type CadOperationType,
} from './operations';
import { cadId, cadJsonShape, record } from './validation';

/** Exact operation keys; IDs are checked here, nested payloads by the resulting document's validation. */
const operationKeys: Record<
  CadOperationType,
  { required: string[]; optional?: string[]; ids: string[] }
> = {
  insertFeatures: {
    required: ['type', 'features'],
    optional: ['parameters', 'profiles', 'sketches', 'bodies'],
    ids: [],
  },
  setDimensions: { required: ['type', 'dimensions'], ids: [] },
  setParameter: {
    required: ['type', 'parameterId'],
    optional: ['value', 'expression'],
    ids: ['parameterId'],
  },
  updateFeature: { required: ['type', 'featureId', 'args'], ids: ['featureId'] },
  updateProfile: { required: ['type', 'profileId', 'plane', 'shape'], ids: ['profileId'] },
  updateSketch: {
    required: ['type', 'sketchId', 'plane', 'entities', 'constraints', 'solved'],
    optional: ['notes'],
    ids: ['sketchId'],
  },
  transformBody: {
    required: ['type', 'bodyId', 'translation', 'rotation'],
    optional: ['unbind'],
    ids: ['bodyId'],
  },
  booleanBodies: {
    required: ['type', 'targetId', 'mode', 'booleanFeatureId', 'placementFeatureId'],
    optional: ['toolId', 'toolIds'],
    ids: ['targetId', 'booleanFeatureId', 'placementFeatureId'],
  },
  setBooleanTools: { required: ['type', 'featureId', 'toolIds'], ids: ['featureId'] },
  patternBodies: {
    required: [
      'type',
      'targetId',
      'toolId',
      'mode',
      'layout',
      'patternFeatureId',
      'placementFeatureId',
    ],
    ids: ['targetId', 'toolId', 'patternFeatureId', 'placementFeatureId'],
  },
  sewBodies: {
    required: [
      'type',
      'targetId',
      'toolIds',
      'toleranceMm',
      'solid',
      'sewFeatureId',
      'placementFeatureId',
    ],
    ids: ['targetId', 'sewFeatureId', 'placementFeatureId'],
  },
  detailBody: {
    required: ['type', 'bodyId', 'feature', 'placementFeatureId'],
    optional: ['panel'],
    ids: ['bodyId', 'placementFeatureId'],
  },
  rebindReferences: { required: ['type', 'bindings'], optional: ['edit'], ids: [] },
  deleteClosure: { required: ['type', 'ids', 'cascade'], ids: [] },
  duplicateClosure: { required: ['type', 'bodyIds', 'idMap'], ids: [] },
  makePart: { required: ['type', 'bodyId', 'part', 'component'], ids: ['bodyId'] },
  rename: { required: ['type', 'targetId', 'name'], ids: ['targetId'] },
  setAppearance: {
    required: ['type', 'bodyId', 'appearance'],
    optional: ['assets'],
    ids: ['bodyId'],
  },
  setBodyMass: { required: ['type', 'bodyId', 'mass'], ids: ['bodyId'] },
  saveNamedView: { required: ['type', 'view'], ids: [] },
  setSpotWeld: { required: ['type', 'weld'], ids: [] },
  removeSpotWeld: { required: ['type', 'id'], ids: ['id'] },
  setProportions: { required: ['type', 'proportions'], ids: [] },
  setDesignTargets: { required: ['type', 'targets'], ids: [] },
  setSightChecks: { required: ['type', 'checks'], ids: [] },
  setToleranceStacks: { required: ['type', 'stacks'], ids: [] },
  setMotions: { required: ['type', 'motions'], ids: [] },
  setUnderlays: { required: ['type', 'underlays'], optional: ['assets'], ids: [] },
  reorderFeatures: { required: ['type', 'featureIds'], ids: [] },
  setKernelBuild: { required: ['type', 'kernelId', 'buildHash'], ids: ['kernelId'] },
  setToleranceSet: { required: ['type', 'set'], ids: [] },
  insertImportedBody: {
    required: ['type', 'assets', 'feature', 'body'],
    optional: ['sheet'],
    ids: [],
  },
  insertComponents: {
    required: ['type', 'parts', 'components'],
    optional: ['assemblyPmi'],
    ids: [],
  },
  setComponentPlacement: {
    required: ['type', 'componentId', 'placement'],
    ids: ['componentId'],
  },
  setPartProperties: { required: ['type', 'partNumber', 'description'], ids: [] },
  setPartBomProperties: {
    required: ['type'],
    optional: ['material', 'sourcing', 'unitCost', 'currency', 'supplier'],
    ids: [],
  },
  setComponentBom: { required: ['type', 'componentId', 'bom'], ids: ['componentId'] },
  insertComponentPattern: { required: ['type', 'pattern'], ids: [] },
  updateComponentPattern: { required: ['type', 'pattern'], ids: [] },
  replacePartSources: { required: ['type', 'parts'], ids: [] },
  insertJoint: { required: ['type', 'joint'], ids: [] },
  updateJoint: { required: ['type', 'joint'], ids: [] },
  setJointValues: { required: ['type', 'jointId', 'values'], ids: ['jointId'] },
  solveAssemblyPoses: { required: ['type'], ids: [] },
  withSolvedPoses: { required: ['type', 'edit', 'poses'], ids: [] },
  insertConfiguration: { required: ['type', 'configuration'], ids: [] },
  overwriteConfiguration: { required: ['type', 'id', 'values'], optional: ['mounts'], ids: ['id'] },
  renameConfiguration: { required: ['type', 'id', 'name'], ids: ['id'] },
  removeConfiguration: { required: ['type', 'id'], ids: ['id'] },
  recallConfiguration: { required: ['type', 'id'], ids: ['id'] },
  insertInterferenceAllowance: { required: ['type', 'allowance'], ids: [] },
  removeInterferenceAllowance: { required: ['type', 'id'], ids: ['id'] },
  setMount: { required: ['type', 'mountId', 'jointId'], ids: ['mountId', 'jointId'] },
  insertMountJoint: { required: ['type', 'joint', 'mount'], ids: [] },
  removeMount: { required: ['type', 'mountId'], ids: ['mountId'] },
  insertGearMesh: { required: ['type', 'mesh', 'coupling'], ids: [] },
  removeGearMesh: { required: ['type', 'meshId', 'angle'], ids: ['meshId'] },
  updateGearMesh: { required: ['type', 'meshId', 'coupling'], ids: ['meshId'] },
};
const idList = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(cadId);

/** Shape gate for operation data from UI, headless callers or proposals. Payload JSON stays data. */
export function assertCadOperation(op: unknown): asserts op is CadOperation {
  // Rejects accessors, cycles, non-finite numbers and class instances before any branch.
  if (cadJsonShape(op)) throw new Error('operation-schema');
  if (!record(op) || typeof op.type !== 'string' || !Object.hasOwn(operationKeys, op.type))
    throw new Error('unsupported-operation');
  const schema = operationKeys[op.type as CadOperationType];
  const allowed = [...schema.required, ...(schema.optional ?? [])];
  if (
    schema.required.some((k) => !Object.hasOwn(op, k)) ||
    Object.keys(op).some((k) => !allowed.includes(k))
  )
    throw new Error('operation-schema');
  if (schema.ids.some((k) => !cadId(op[k]))) throw new Error('operation-schema');
  if (op.type === 'setDimensions') {
    if (
      !Array.isArray(op.dimensions) ||
      !op.dimensions.length ||
      !op.dimensions.every(
        (d) =>
          record(d) &&
          Object.keys(d).length === 2 &&
          cadId(d.parameterId) &&
          Number.isFinite(d.value),
      )
    )
      throw new Error('operation-schema');
    return;
  }
  const ok =
    op.type === 'insertFeatures'
      ? ['features', 'parameters', 'profiles', 'sketches', 'bodies'].every(
          (k) => op[k] === undefined || Array.isArray(op[k]),
        )
      : op.type === 'setParameter'
        ? Object.hasOwn(op, 'expression')
          ? !Object.hasOwn(op, 'value') && record(op.expression)
          : typeof op.value === 'number' && Number.isFinite(op.value)
        : op.type === 'transformBody'
          ? op.unbind === undefined || op.unbind === true
          : op.type === 'booleanBodies'
            ? ['union', 'cut', 'common'].includes(op.mode as string) &&
              (Object.hasOwn(op, 'toolIds')
                ? !Object.hasOwn(op, 'toolId') && idList(op.toolIds)
                : cadId(op.toolId))
            : op.type === 'setBooleanTools'
              ? idList(op.toolIds)
              : op.type === 'patternBodies'
                ? ['union', 'cut'].includes(op.mode as string) && record(op.layout)
                : op.type === 'sewBodies'
                  ? idList(op.toolIds) &&
                    typeof op.toleranceMm === 'number' &&
                    typeof op.solid === 'boolean'
                  : op.type === 'detailBody'
                    ? record(op.feature) &&
                      (op.panel === undefined ||
                        (record(op.panel) && record(op.panel.feature) && record(op.panel.body)))
                    : op.type === 'rebindReferences'
                      ? Array.isArray(op.bindings) &&
                        op.bindings.length > 0 &&
                        op.bindings.every(
                          (b) =>
                            record(b) &&
                            cadId(b.featureId) &&
                            Array.isArray(b.path) &&
                            record(b.ref),
                        ) &&
                        (op.edit === undefined ||
                          (record(op.edit) &&
                            op.edit.type !== 'rebindReferences' &&
                            op.edit.type !== 'withSolvedPoses' &&
                            (assertCadOperation(op.edit), true)))
                      : op.type === 'withSolvedPoses'
                        ? record(op.poses) &&
                          record(op.edit) &&
                          op.edit.type !== 'withSolvedPoses' &&
                          (assertCadOperation(op.edit), true)
                        : op.type === 'insertJoint' || op.type === 'updateJoint'
                          ? record(op.joint)
                          : op.type === 'insertMountJoint'
                            ? record(op.joint) &&
                              record(op.mount) &&
                              cadId(op.mount.id) &&
                              (op.mount.name === undefined || typeof op.mount.name === 'string')
                            : op.type === 'setMount' || op.type === 'removeMount'
                              ? true
                              : op.type === 'insertGearMesh' || op.type === 'updateGearMesh'
                                ? (op.type !== 'insertGearMesh' || record(op.mesh)) &&
                                  record(op.coupling) &&
                                  Number.isFinite(op.coupling.ratio) &&
                                  Number.isFinite(op.coupling.offset)
                                : op.type === 'removeGearMesh'
                                  ? Number.isFinite(op.angle)
                                  : op.type === 'setJointValues' ||
                                      op.type === 'overwriteConfiguration'
                                    ? record(op.values) &&
                                      (op.type !== 'overwriteConfiguration' ||
                                        op.mounts === undefined ||
                                        record(op.mounts))
                                    : op.type === 'insertConfiguration'
                                      ? record(op.configuration)
                                      : op.type === 'insertInterferenceAllowance'
                                        ? record(op.allowance)
                                        : op.type === 'renameConfiguration'
                                          ? typeof op.name === 'string'
                                          : op.type === 'removeConfiguration' ||
                                              op.type === 'recallConfiguration' ||
                                              op.type === 'removeInterferenceAllowance'
                                            ? true
                                            : op.type === 'solveAssemblyPoses'
                                              ? true
                                              : op.type === 'deleteClosure'
                                                ? idList(op.ids) && typeof op.cascade === 'boolean'
                                                : op.type === 'duplicateClosure'
                                                  ? idList(op.bodyIds) && record(op.idMap)
                                                  : op.type === 'makePart'
                                                    ? record(op.part) && record(op.component)
                                                    : op.type === 'rename'
                                                      ? typeof op.name === 'string'
                                                      : op.type === 'setAppearance'
                                                        ? record(op.appearance) &&
                                                          (op.assets === undefined ||
                                                            Array.isArray(op.assets))
                                                        : op.type === 'setBodyMass'
                                                          ? op.mass === null || record(op.mass)
                                                          : op.type === 'saveNamedView'
                                                            ? record(op.view)
                                                            : op.type === 'setSpotWeld'
                                                              ? record(op.weld)
                                                              : op.type === 'removeSpotWeld'
                                                                ? true
                                                                : op.type === 'setProportions'
                                                                  ? op.proportions === null ||
                                                                    record(op.proportions)
                                                                  : op.type === 'setDesignTargets'
                                                                    ? Array.isArray(op.targets) &&
                                                                      op.targets.every(record)
                                                                    : op.type === 'setMotions'
                                                                      ? Array.isArray(op.motions) &&
                                                                        op.motions.every(record)
                                                                      : op.type === 'setUnderlays'
                                                                        ? Array.isArray(
                                                                            op.underlays,
                                                                          ) &&
                                                                          op.underlays.every(
                                                                            record,
                                                                          ) &&
                                                                          (op.assets ===
                                                                            undefined ||
                                                                            (Array.isArray(
                                                                              op.assets,
                                                                            ) &&
                                                                              op.assets.every(
                                                                                record,
                                                                              )))
                                                                        : op.type ===
                                                                            'setToleranceStacks'
                                                                          ? Array.isArray(
                                                                              op.stacks,
                                                                            ) &&
                                                                            op.stacks.every(record)
                                                                          : op.type ===
                                                                              'reorderFeatures'
                                                                            ? idList(op.featureIds)
                                                                            : op.type ===
                                                                                'setKernelBuild'
                                                                              ? typeof op.buildHash ===
                                                                                'string'
                                                                              : op.type ===
                                                                                  'setToleranceSet'
                                                                                ? typeof op.set ===
                                                                                  'string'
                                                                                : op.type ===
                                                                                    'insertImportedBody'
                                                                                  ? Array.isArray(
                                                                                      op.assets,
                                                                                    ) &&
                                                                                    record(
                                                                                      op.feature,
                                                                                    ) &&
                                                                                    record(op.body)
                                                                                  : op.type ===
                                                                                      'insertComponents'
                                                                                    ? Array.isArray(
                                                                                        op.parts,
                                                                                      ) &&
                                                                                      Array.isArray(
                                                                                        op.components,
                                                                                      ) &&
                                                                                      op.components
                                                                                        .length >
                                                                                        0 &&
                                                                                      (op.assemblyPmi ===
                                                                                        undefined ||
                                                                                        record(
                                                                                          op.assemblyPmi,
                                                                                        ))
                                                                                    : op.type ===
                                                                                        'setComponentPlacement'
                                                                                      ? record(
                                                                                          op.placement,
                                                                                        )
                                                                                      : op.type ===
                                                                                          'replacePartSources'
                                                                                        ? Array.isArray(
                                                                                            op.parts,
                                                                                          ) &&
                                                                                          op.parts
                                                                                            .length >
                                                                                            0 &&
                                                                                          op.parts.every(
                                                                                            (p) =>
                                                                                              record(
                                                                                                p,
                                                                                              ) &&
                                                                                              cadId(
                                                                                                p.partId,
                                                                                              ) &&
                                                                                              record(
                                                                                                p.source,
                                                                                              ) &&
                                                                                              record(
                                                                                                p.hint,
                                                                                              ),
                                                                                          )
                                                                                        : op.type ===
                                                                                              'insertComponentPattern' ||
                                                                                            op.type ===
                                                                                              'updateComponentPattern'
                                                                                          ? record(
                                                                                              op.pattern,
                                                                                            )
                                                                                          : op.type ===
                                                                                              'setComponentBom'
                                                                                            ? op.bom ===
                                                                                                'include' ||
                                                                                              op.bom ===
                                                                                                'exclude'
                                                                                            : op.type ===
                                                                                                'setPartProperties'
                                                                                              ? typeof op.partNumber ===
                                                                                                  'string' &&
                                                                                                typeof op.description ===
                                                                                                  'string'
                                                                                              : op.type ===
                                                                                                  'setPartBomProperties'
                                                                                                ? op.material ===
                                                                                                    undefined ||
                                                                                                  record(
                                                                                                    op.material,
                                                                                                  )
                                                                                                : op.type ===
                                                                                                    'updateFeature'
                                                                                                  ? record(
                                                                                                      op.args,
                                                                                                    )
                                                                                                  : op.type ===
                                                                                                      'updateSketch'
                                                                                                    ? record(
                                                                                                        op.plane,
                                                                                                      ) &&
                                                                                                      Array.isArray(
                                                                                                        op.entities,
                                                                                                      ) &&
                                                                                                      Array.isArray(
                                                                                                        op.constraints,
                                                                                                      ) &&
                                                                                                      record(
                                                                                                        op.solved,
                                                                                                      ) &&
                                                                                                      (op.notes ===
                                                                                                        undefined ||
                                                                                                        Array.isArray(
                                                                                                          op.notes,
                                                                                                        ))
                                                                                                    : op.type ===
                                                                                                        'setSightChecks'
                                                                                                      ? Array.isArray(
                                                                                                          op.checks,
                                                                                                        ) &&
                                                                                                        op.checks.every(
                                                                                                          record,
                                                                                                        )
                                                                                                      : record(
                                                                                                          op.plane,
                                                                                                        ) &&
                                                                                                        record(
                                                                                                          op.shape,
                                                                                                        );
  if (!ok) throw new Error('operation-schema');
}

export interface CadCommandOptions {
  /** contentHash of the base the operation was prepared against; `apply` throws on any other base. */
  expectedHash: string;
  /** Trusted, current edit authority, re-read on apply. */
  canEdit: () => boolean;
  /** contentHash of the kernel-verified candidate; `apply` throws if its result differs. */
  expectedResultHash?: string;
  context?: LocalCommandContext;
}
const labels: Record<CadOperationType, string> = {
  insertFeatures: 'Add features',
  setDimensions: 'Change dimensions',
  setParameter: 'Change dimension',
  updateFeature: 'Edit feature',
  updateProfile: 'Edit profile',
  updateSketch: 'Edit sketch',
  transformBody: 'Move body',
  booleanBodies: 'Combine bodies',
  deleteClosure: 'Delete',
  duplicateClosure: 'Duplicate',
  makePart: 'Make part',
  rename: 'Rename',
  setAppearance: 'Change appearance',
  setBodyMass: 'Change mass',
  saveNamedView: 'Save view',
  setSpotWeld: 'Spot welds',
  removeSpotWeld: 'Remove spot welds',
  setProportions: 'Proportions',
  setDesignTargets: 'Design targets',
  setSightChecks: 'Sight checks',
  setToleranceStacks: 'Tolerance stacks',
  setMotions: 'Motions',
  setUnderlays: 'Underlays',
  reorderFeatures: 'Reorder features',
  setKernelBuild: 'Change kernel build',
  setToleranceSet: 'Change tolerance set',
  insertImportedBody: 'Import STEP',
  insertComponents: 'Insert part',
  setComponentPlacement: 'Move component',
  setPartProperties: 'Part properties',
  setPartBomProperties: 'Part material and cost',
  setComponentBom: 'Count in BOM',
  insertComponentPattern: 'Pattern component',
  updateComponentPattern: 'Edit component pattern',
  replacePartSources: 'Update part version',
  detailBody: 'Add detail',
  setBooleanTools: 'Change Boolean tools',
  patternBodies: 'Pattern body',
  sewBodies: 'Sew sheets',
  rebindReferences: 'Choose references again',
  insertJoint: 'Add joint',
  updateJoint: 'Edit joint',
  setJointValues: 'Move joint',
  solveAssemblyPoses: 'Solve poses again',
  withSolvedPoses: 'Edit',
  insertConfiguration: 'Save form',
  overwriteConfiguration: 'Overwrite form',
  renameConfiguration: 'Rename form',
  removeConfiguration: 'Delete form',
  recallConfiguration: 'Recall form',
  insertInterferenceAllowance: 'Allow overlap',
  removeInterferenceAllowance: 'Remove allowance',
  setMount: 'Switch mount',
  insertMountJoint: 'Add mount',
  removeMount: 'Remove mount',
  insertGearMesh: 'Mesh gears',
  removeGearMesh: 'Remove gear mesh',
  updateGearMesh: 'Mesh gears again',
};

/**
 * One ordinary EditorSession transaction for an operation. Geometry-producing operations
 * reach this only through the kernel coordinator's prepare/ticket boundary (operations.md);
 * the command still re-checks base, authority and schema itself.
 */
export function cadEditorCommand(
  op: CadOperation,
  options: CadCommandOptions,
): EditorCommand<CadDocument> {
  assertCadOperation(op);
  const prepared = structuredClone(op);
  const run = (content: CadDocument) => {
    if (!options.canEdit()) throw new Error('permission-denied');
    if (cadContentHash(content) !== options.expectedHash) throw new Error('cad-base-mismatch');
    const next = applyCadOperation(content, prepared);
    if (options.expectedResultHash && cadContentHash(next) !== options.expectedResultHash)
      throw new Error('cad-candidate-mismatch');
    return next;
  };
  // Solved poses ride on the edit they belong to: it is named as that edit.
  const shown = op.type === 'withSolvedPoses' ? op.edit : op;
  const cmd = options.context
    ? immutableCommand(`cad.${shown.type}`, labels[shown.type], run, options.context)
    : immutableCommand(`cad.${shown.type}`, labels[shown.type], run);
  return withCommandReads(cmd, { content: ['*'] });
}
export type { CadDocument };
