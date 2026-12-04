import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DATA_PROJECTOR_PACKAGES,
  dataProjectorIntegrity,
  dataProjectorSourcePaths,
} from './data-integrity';

const root = new URL('../../../../packages/', import.meta.url);
function closure(): string[] {
  const dirOf = new Map<string, string>();
  for (const dir of readdirSync(root)) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(`${dir}/package.json`, root), 'utf8'));
      dirOf.set(pkg.name, dir);
    } catch {
      // not a package
    }
  }
  const seen = new Set<string>();
  const walk = (name: string) => {
    const dir = dirOf.get(name);
    if (!dir || seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(new URL(`${dir}/package.json`, root), 'utf8'));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) walk(dep);
  };
  walk('@editor-platform/structured-data');
  return [...seen].sort();
}

describe('Data projector code identity (O2c)', () => {
  it('covers exactly the declared dependency closure of structured-data', () => {
    expect([...DATA_PROJECTOR_PACKAGES]).toEqual(closure());
    const covered = new Set(dataProjectorSourcePaths().map((p) => p.split('/')[0]));
    expect([...covered].sort()).toEqual(closure());
    expect(dataProjectorSourcePaths()).toContain('structured-data/src/charts.ts');
    expect(dataProjectorSourcePaths()).toContain('editor-core/src/index.ts');
    expect(dataProjectorSourcePaths().some((p) => p.includes('.test.'))).toBe(false);
  });
  it('is one stable digest', async () => {
    const a = await dataProjectorIntegrity();
    expect(a).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await dataProjectorIntegrity()).toBe(a);
  });
});
