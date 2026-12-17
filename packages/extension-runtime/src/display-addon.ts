import {
  DISPLAY_ADDON,
  DISPLAY_MODULE_EXPORTS,
  type DisplayAddonDeclaration,
  type DisplayModuleExport,
} from '@editor-platform/extension-contract';
import type { VerifiedPackage } from './package';

/** Limits on a `display@0-draft` declaration (data only). */
export const DISPLAY_ADDON_LIMITS = Object.freeze({ units: 64, label: 40, name: 64, inputs: 16 });

const plain = (v: unknown): v is Record<string, unknown> =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;
const only = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).every((k) => keys.includes(k));
const name = (v: unknown) =>
  typeof v === 'string' &&
  /^[a-z][a-z0-9.-]{0,63}$/.test(v) &&
  v.length <= DISPLAY_ADDON_LIMITS.name;
const label = (v: unknown) =>
  typeof v === 'string' && v.trim().length > 0 && [...v].length <= DISPLAY_ADDON_LIMITS.label;
const pointer = (v: unknown) => typeof v === 'string' && v.length <= 200 && /^(\/[^/]+)+$/.test(v);

/**
 * Shape problems in a `display@0-draft` declaration (empty when its shape is usable). The family,
 * icon and unit rules themselves are checked where the kind is registered (artifact-kinds).
 */
export function displayAddonProblems(input: unknown): string[] {
  if (!plain(input)) return ['not an object'];
  if (!only(input, ['version', 'family', 'iconName', 'units', 'preview', 'module']))
    return ['unknown field'];
  if (input.version !== DISPLAY_ADDON) return ['unsupported version'];
  const out: string[] = [];
  if (!name(input.family)) out.push('family');
  if (input.iconName !== undefined && !name(input.iconName)) out.push('iconName');
  if (input.units !== undefined) {
    if (!Array.isArray(input.units) || input.units.length > DISPLAY_ADDON_LIMITS.units)
      out.push('units');
    else
      for (const unit of input.units) {
        if (
          !plain(unit) ||
          !only(unit, ['id', 'label', 'at', 'sameMembersAs', 'memberKey']) ||
          !name(unit.id) ||
          !plain(unit.label) ||
          !only(unit.label, ['ja', 'en']) ||
          !label(unit.label.ja) ||
          !label(unit.label.en) ||
          (unit.at !== undefined && !pointer(unit.at)) ||
          (unit.sameMembersAs !== undefined && !name(unit.sameMembersAs)) ||
          (unit.memberKey !== undefined &&
            !(typeof unit.memberKey === 'string' && /^[A-Za-z_][\w-]{0,63}$/.test(unit.memberKey)))
        ) {
          out.push('unit');
          break;
        }
      }
  }
  if (input.preview !== undefined) {
    const p = input.preview;
    if (
      !plain(p) ||
      !only(p, ['capability', 'inputs']) ||
      !['outline', 'image', 'none'].includes(p.capability as string) ||
      (p.inputs !== undefined &&
        (!Array.isArray(p.inputs) ||
          p.inputs.length > DISPLAY_ADDON_LIMITS.inputs ||
          new Set(p.inputs).size !== p.inputs.length ||
          !p.inputs.every(name)))
    )
      out.push('preview');
  }
  if (input.module !== undefined) {
    const m = input.module;
    if (
      !plain(m) ||
      !only(m, ['entry', 'sha256', 'exports']) ||
      typeof m.entry !== 'string' ||
      m.entry.length > 200 ||
      !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:mjs|js)$/.test(m.entry) ||
      typeof m.sha256 !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(m.sha256) ||
      !Array.isArray(m.exports) ||
      !m.exports.length ||
      new Set(m.exports).size !== m.exports.length ||
      !m.exports.every((e) => (DISPLAY_MODULE_EXPORTS as readonly unknown[]).includes(e))
    )
      out.push('module');
  }
  const p = input.preview as DisplayAddonDeclaration['preview'];
  const exports = ((input.module as DisplayAddonDeclaration['module'])?.exports ??
    []) as readonly DisplayModuleExport[];
  if (p?.capability === 'image' && !exports.includes('image'))
    out.push('an image preview needs a module exporting image');
  return out;
}

/**
 * The display module of a verified package: its exact bytes (rechecked against the package pin and
 * the module's own declared hash on every read) and the functions it exports. Undefined when the
 * package declares no module. Run it only with `runIsolatedDisplay`.
 */
export async function admittedDisplayModule(
  verified: VerifiedPackage,
): Promise<{ source: Uint8Array; exports: readonly DisplayModuleExport[] } | undefined> {
  const module = verified.manifest.addons?.display?.module;
  if (!module) return undefined;
  const bytes = verified.readFile(module.entry);
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))),
    (v) => v.toString(16).padStart(2, '0'),
  ).join('');
  if (`sha256:${digest}` !== module.sha256) throw Error('Untrusted display module');
  verified.assertTrusted();
  return Object.freeze({ source: bytes, exports: Object.freeze([...module.exports]) });
}
