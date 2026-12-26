import { describe, it, expect } from 'vitest';
import { DataSession } from '@editor-platform/structured-data/session';
import {
  addRow,
  removeRow,
  setCell,
  isStructuredData,
} from '@editor-platform/structured-data/model';
import { createFilmLedger, inspectLedger, orderedShots } from './film-ledger';

describe('Film ledgers in Data', () => {
  it('keeps stable shot IDs through reordering, reopening and undo without recycling deleted IDs', () => {
    const { content } = createFilmLedger('shot-list');
    expect(isStructuredData(content)).toBe(true);
    const session = new DataSession(content);
    const original = orderedShots(content)[0]!;
    session.execute(addRow());
    const second = session.content.rows[1]!.id;
    const assignment = inspectLedger(session.content)!.assign!;
    session.readOnly = true;
    expect(() => session.execute(assignment)).toThrow();
    session.readOnly = false;
    session.execute(assignment);
    expect(() => session.execute(assignment)).toThrow();
    session.execute(setCell(second, 'shotId', original.id));
    expect(() => orderedShots(session.content)).toThrow();
    session.undo();
    session.execute(setCell(second, 'shotOrder', 1));
    expect(() => orderedShots(session.content)).toThrow();
    session.execute(setCell(content.rows[0]!.id, 'shotOrder', 2));
    session.execute(setCell(second, 'durationTicks', 1001));
    session.execute(setCell(second, 'timescale', 30000));
    const saved = JSON.parse(JSON.stringify(session.content));
    expect(isStructuredData(saved)).toBe(true);
    expect(orderedShots(saved)).toEqual([
      { id: 'ST-' + second, order: 1, duration: { value: 1001, timescale: 30000 } },
      { ...original, order: 2 },
    ]);
    session.execute(removeRow(second));
    session.undo();
    expect(session.content).toEqual(saved);
    session.redo();
    session.execute(addRow());
    expect(inspectLedger(session.content)!.expected).not.toBe('ST-' + second);
    session.execute(setCell(content.rows[0]!.id, 'timescale', 0));
    expect(() => orderedShots(session.content)).toThrow();
  });
  it('rejects a second accepted take for a shot and preserves explicit rejection', () => {
    const { content } = createFilmLedger('take-list');
    const session = new DataSession(content);
    for (let i = 0; i < 2; i++) {
      session.execute(addRow());
      session.execute(inspectLedger(session.content)!.assign!);
      const id = session.content.rows[i]!.id;
      session.execute(setCell(id, 'shotId', 'ST-source'));
      session.execute(setCell(id, 'decision', '採用'));
    }
    expect(inspectLedger(session.content)!.problem).toContain('採用が重複');
    session.execute(setCell(session.content.rows[1]!.id, 'decision', '却下'));
    expect(inspectLedger(session.content)).toEqual({ count: 2, shot: false });
    expect(isStructuredData(session.content)).toBe(true);
    expect(() => orderedShots(session.content)).toThrow();
  });
});
