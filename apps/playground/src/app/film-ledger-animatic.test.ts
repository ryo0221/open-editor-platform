import { expect, it } from 'vitest';
import { DataSession } from '@editor-platform/structured-data/session';
import { addRow, setCell } from '@editor-platform/structured-data/model';
import {
  createAnimation2,
  prepareAnimation2,
  createPreparedAnimationEmbed2,
} from '@editor-platform/animation-core/v2';
import { time, readFilmJson } from '@editor-platform/video-core';
import { createFilmLedger, inspectLedger } from './film-ledger';
import { buildAnimatic, pinTake, animaticFrame } from './film-ledger-animatic';

function source(versionId: string) {
  const prepared = prepareAnimation2(createAnimation2());
  return createPreparedAnimationEmbed2(
    { artifactId: 'a', versionId, compositionId: 'root', contentHash: prepared.contentHash },
    prepared,
    versionId,
  );
}
it('cuts on the exact ST boundary and keeps the selected immutable take after reopening', () => {
  const shots = new DataSession(createFilmLedger('shot-list').content);
  const takes = new DataSession(createFilmLedger('take-list').content);
  const old = source('v1'),
    next = source('v2');
  shots.execute(addRow());
  shots.execute(inspectLedger(shots.content)!.assign!);
  for (const [i, row] of shots.content.rows.entries()) {
    shots.execute(setCell(row.id, 'shotOrder', 2 - i));
    shots.execute(setCell(row.id, 'durationTicks', 1001));
    shots.execute(setCell(row.id, 'timescale', 30000));
    takes.execute(addRow());
    takes.execute(inspectLedger(takes.content)!.assign!);
    const id = takes.content.rows[i]!.id;
    takes.execute(setCell(id, 'shotId', row.values.shotId!));
    const command = pinTake(takes.content, id, i ? old : next);
    takes.readOnly = true;
    expect(() => takes.execute(command)).toThrow();
    takes.readOnly = false;
    takes.execute(command);
    takes.undo();
    takes.redo();
    takes.execute(setCell(id, 'decision', '採用'));
    expect(() => takes.execute(command)).toThrow();
    expect(() => pinTake(takes.content, id, next)).toThrow();
  }
  const saved = JSON.parse(JSON.stringify(takes.content));
  const rate = time(30000, 1001);
  expect(() => buildAnimatic(shots.content, saved, [next], rate)).toThrow(/固定版/);
  const { video, resolved } = buildAnimatic(shots.content, saved, [next, old], rate);
  expect(video.sequence.duration).toEqual(time(2002, 30000));
  expect(animaticFrame(resolved, time(1000, 30000)).embed.source).toEqual(old.source);
  expect(animaticFrame(resolved, time(1001, 30000))).toMatchObject({
    tick: 0,
    embed: { source: next.source },
  });
  expect(() => animaticFrame(resolved, video.sequence.duration)).toThrow();
  expect(readFilmJson(JSON.stringify(video), (r) => (r.versionId === 'v1' ? old : next)).ok).toBe(
    true,
  );
  takes.undo();
  expect(() => buildAnimatic(shots.content, takes.content, [next, old], rate)).toThrow(/採用/);
});
