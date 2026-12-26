import { canonicalJson } from '@editor-platform/artifact-core';
import {
  configurationLimitViolations,
  configurationStale,
  currentConfigurationValues,
  type CadConfiguration,
} from './configurations';
import { cadJointLimits } from './joints';
import type { CadDocument } from './model';
import { currentMounts } from './mounts';
import { assertCad, cadId, cadJsonShape, record } from './validation';

export const configurationReviewBytes = 4 * 1024 * 1024;

export interface ConfigurationReview {
  id: string;
  current?: CadConfiguration;
  incoming?: CadConfiguration;
  candidate?: CadConfiguration;
  inherited: string[];
  changes: string[];
  reason?: string;
}

/** Read a data-only joint/configuration exchange. No installation of joints or inferred motion. */
export function reviewConfigurations(doc: CadDocument, json: string): ConfigurationReview[] {
  if (json.length > configurationReviewBytes) throw Error('入力が大きすぎます');
  const data: unknown = JSON.parse(json);
  if (
    cadJsonShape(data) ||
    !record(data) ||
    Object.keys(data).some((k) => !['joints', 'configurations'].includes(k)) ||
    !Array.isArray(data.joints) ||
    data.joints.length > cadJointLimits.joints ||
    !Array.isArray(data.configurations)
  )
    throw Error('関節と形態の JSON を確認してください');
  const types = new Map<string, string>();
  for (const j of data.joints) {
    if (!record(j) || !cadId(j.id) || types.has(j.id) || typeof j.type !== 'string')
      throw Error('関節の ID または型が不正です');
    types.set(j.id, j.type);
  }
  // CAD validation enforces literal dimensions, IDs, reserved keys and bounded collections.
  const exchange = { ...doc, configurations: data.configurations };
  assertCad(exchange);
  const input = new Map(exchange.configurations!.map((f) => [f.id, f]));
  const local = new Map((doc.configurations ?? []).map((f) => [f.id, f]));
  const joints = new Map(doc.joints.map((j) => [j.id, j.type]));
  return Array.from(new Set([...local.keys(), ...input.keys()]), (id) => {
    const current = local.get(id),
      incoming = input.get(id);
    const result: ConfigurationReview = { id, current, incoming, inherited: [], changes: [] };
    if (!incoming) return result;
    const baseline = current?.values ?? currentConfigurationValues(doc);
    const ids = Object.keys(incoming.values);
    result.inherited = Object.keys(baseline).filter((k) => !Object.hasOwn(incoming.values, k));
    result.changes = ids.filter(
      (k) =>
        !Object.hasOwn(baseline, k) ||
        canonicalJson(baseline[k]) !== canonicalJson(incoming.values[k]),
    );
    const mismatch = ids.find((k) => !types.has(k) || types.get(k) !== joints.get(k));
    if (mismatch) return { ...result, reason: '関節の型または参照が一致しません ' + mismatch };
    if (!ids.length || incoming.mounts)
      return { ...result, reason: '値がない形態と取付の切替は対象外です' };
    const mounts = current?.mounts ?? currentMounts(doc);
    const candidate = {
      ...incoming,
      values: { ...baseline, ...incoming.values },
      ...(mounts ? { mounts } : {}),
    };
    if (configurationStale(doc, candidate))
      return { ...result, reason: '軸または関節が一致しません' };
    if (configurationLimitViolations(doc, candidate.values).length)
      return { ...result, reason: '可動限界を超えています' };
    return { ...result, candidate: structuredClone(candidate) };
  });
}
