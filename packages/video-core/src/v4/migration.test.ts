import { EditorSession } from '@editor-platform/editor-core';
import { expect, it } from 'vitest';
import { fixture } from '../v3/fixture.test-support';
import {
  migrateVideoV3,
  videoCommandV4,
  readFilmJson,
  resolveVideoV4,
  time,
  type VideoContentV3,
  type VideoContentV4,
} from '../index';

function pin(version = 'v1', x = 0) {
  const clip = fixture(version, x).sequence.clips[0];
  if (clip.kind !== 'animation') throw Error('Fixture');
  return clip.embed;
}

it('migrates a reviewed draft and reopens exactly the same evaluator input, with shared history', () => {
  const original = fixture();
  const session = new EditorSession<VideoContentV3 | VideoContentV4>(original);
  const resolve = () => pin();
  session.execute(migrateVideoV3(original, resolve));
  const json = JSON.stringify(session.content);
  expect(json).not.toContain('snapshot');
  const result = readFilmJson(json, resolve);
  if (!result.ok || result.content.schema !== 'video-core-prototype-v4') throw Error('Reopen');
  expect(result.content.sequence.clips[0]).toMatchObject({
    sourceRef: pin().source,
    sourceInTick: 0,
    sourceOutTick: 960000,
  });
  expect(resolveVideoV4(result.content, resolve)).toEqual(original);
  expect(readFilmJson(json)).toMatchObject({ ok: false, code: 'invalid-content' });
  session.undo();
  expect(session.content).toEqual(original);
  session.redo();
  expect(JSON.stringify(session.content)).toBe(json);
});

it('rejects absent, different or forged versions atomically and never upgrades on read', () => {
  const original = fixture();
  const session = new EditorSession<VideoContentV3 | VideoContentV4>(original);
  for (const resolve of [
    () => undefined,
    () => pin('v2'),
    () => pin('v1', 5),
    () => ({ ...pin('v1', 5), source: pin().source }),
  ]) {
    expect(() => session.execute(migrateVideoV3(original, resolve))).toThrow();
    expect(session.content).toEqual(original);
  }
  expect(() => session.execute(migrateVideoV3(fixture('v2'), () => pin()))).toThrow(
    'Reviewed Video changed',
  );
  expect(readFilmJson(JSON.stringify(original), () => pin('v2'))).toEqual({
    ok: true,
    content: original,
  });
});

it('rejects mixed formats, partial ticks, unrecognized fields, bad hashes and dangling references', () => {
  const original = fixture();
  const session = new EditorSession<VideoContentV3 | VideoContentV4>(original);
  session.execute(migrateVideoV3(original, () => pin()));
  for (const patch of [
    { embed: pin() },
    { sourceOut: time(4) },
    { sourceOutTick: 0.25 },
    { sourceInTick: 1 },
    { authorized: true },
    { sourceRef: { ...pin().source, contentHash: 'bad' } },
    { trackId: 'gone' },
  ]) {
    const body = structuredClone(session.content);
    Object.assign(body.sequence.clips[0], patch);
    expect(readFilmJson(JSON.stringify(body), () => pin())).toMatchObject({
      ok: false,
      code: 'invalid-content',
    });
  }
});

it('splits a reopened pin through existing timeline commands and refuses a revoked version', () => {
  const resolve = () => pin();
  const original = fixture();
  const migrated = migrateVideoV3(original, resolve).apply(original);
  if (migrated.schema !== 'video-core-prototype-v4') throw Error('Migration');
  const reopened = readFilmJson(JSON.stringify(migrated), resolve);
  if (!reopened.ok || reopened.content.schema !== 'video-core-prototype-v4') throw Error('Reopen');
  const session = new EditorSession(reopened.content);
  const edit = {
    type: 'split' as const,
    clipId: 'animation-clip',
    at: time(2),
    rightIds: { 'animation-clip': 'right' },
  };
  expect(() => session.execute(videoCommandV4(edit, () => undefined))).toThrow();
  expect(session.content).toEqual(migrated);
  session.execute(videoCommandV4(edit, resolve));
  expect(session.content.sequence.clips).toMatchObject([
    { id: 'animation-clip', sourceOutTick: 480000, sourceRef: pin().source },
    { id: 'right', sourceInTick: 480000, sourceRef: pin().source },
  ]);
  const result = readFilmJson(JSON.stringify(session.content), resolve);
  expect(result).toEqual({ ok: true, content: session.content });
  session.undo();
  expect(session.content).toEqual(migrated);
  session.redo();
  expect(session.content.sequence.clips).toHaveLength(2);
});
