import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { scheduleKind } from '@editor-platform/schedule/kind';
import type { ScheduleDocument } from '@editor-platform/schedule/model';
import { scheduleProposalDiff } from '@editor-platform/schedule/proposal-diff';

const definition = scheduleKind(() => 'Asia/Tokyo');
const kind = definition as unknown as PrepareKind<ScheduleDocument>;
const base = definition.operations!.conformance!.content();
const op = (id: string, input: Record<string, unknown>): OperationRequest => ({
  id,
  version: '1.0.0',
  input,
});
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 's', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3b Schedule operations', () => {
  it('declares event operations and reviews with the Schedule diff', () => {
    const registry = createKindRegistry([registerKind(definition)]);
    expect(registry.operationsOf('schedule').map((d) => d.id)).toEqual([
      'event.add',
      'event.move',
      'event.set-text',
      'event.delete',
    ]);
    expect(reviewDiffOf(kind)).toBe(scheduleProposalDiff);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('adds timed events in the Schedule zone and all-day events by dates, and moves in wall time', async () => {
    const ready = await prepare([
      op('event.add', { id: 'a', title: 'A', start: '2026-12-15T09:00', end: '2026-12-15T10:00' }),
      op('event.add', {
        id: 'b',
        title: 'B',
        start: '2026-12-16',
        end: '2026-12-17',
        allDay: true,
      }),
      op('event.move', { event: 'kickoff', days: 0, minutes: 90 }),
    ]);
    if (ready.status !== 'ready') throw ready;
    const after = ready.result as ScheduleDocument;
    expect(after.events.find((e) => e.id === 'a')?.time).toEqual({
      kind: 'timed',
      startLocal: '2026-12-15T09:00',
      endLocal: '2026-12-15T10:00',
      timeZone: 'Asia/Tokyo',
    });
    expect(after.events.find((e) => e.id === 'b')?.time).toEqual({
      kind: 'allDay',
      startDate: '2026-12-16',
      endDateExclusive: '2026-12-17',
    });
    expect(after.events[0].time).toMatchObject({
      startLocal: '2026-12-14T11:30',
      endLocal: '2026-12-14T12:30',
    });
    if (ready.review.review.status !== 'ready') throw ready.review;
    expect(ready.review.review.changes.map((c) => [c.elementId, c.kind])).toEqual(
      expect.arrayContaining([
        ['a', 'added'],
        ['b', 'added'],
      ]),
    );
  });

  it('refuses taken IDs, missing events, malformed times, empty edits and Schedule rule failures', async () => {
    const add = (input: Record<string, unknown>) =>
      prepare([
        op('event.add', {
          id: 'x',
          title: 'X',
          start: '2026-12-15T09:00',
          end: '2026-12-15T10:00',
          ...input,
        }),
      ]);
    expect(await add({ id: 'kickoff' })).toMatchObject({ reason: 'invalid-input' });
    expect(await add({ start: '2026-12-15 09:00' })).toMatchObject({ status: 'refused' });
    expect(await add({ end: '2026-12-15T08:00' })).toMatchObject({ status: 'refused' });
    expect(await add({ allDay: true })).toMatchObject({ status: 'refused' });
    expect(await prepare([op('event.move', { event: 'nope', days: 1, minutes: 0 })])).toMatchObject(
      {
        status: 'refused',
      },
    );
    expect(
      await prepare([op('event.move', { event: 'kickoff', days: 0, minutes: 0 })]),
    ).toMatchObject({
      reason: 'invalid-input',
    });
    expect(await prepare([op('event.set-text', { event: 'kickoff' })])).toMatchObject({
      reason: 'invalid-input',
    });
    expect(await prepare([op('event.delete', { event: 'nope' })])).toMatchObject({
      status: 'refused',
    });
  });
});
