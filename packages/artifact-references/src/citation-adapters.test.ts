import { describe, expect, it } from 'vitest';
import type {
  AcceptedCitationDeclaration,
  CitationDestinationAdapter,
  CitationPlace,
  CitationSourceAdapter,
  HeldCitation,
  ProvidedCitationDeclaration,
  ReferenceSnapshot,
} from '@editor-platform/extension-contract';
import {
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  checkedCitationDestination,
  checkedCitationSource,
  defaultRepresentationRegistry,
  quantityFormat,
} from './citations';
import { png } from './testing/png';

type Sheet = { cells: Record<string, number> };
const isSheet = (v: unknown): v is Sheet =>
  !!v &&
  typeof v === 'object' &&
  !!(v as Sheet).cells &&
  Object.values((v as Sheet).cells).every((n) => Number.isFinite(n));
const snapshot = (cells: Record<string, number>, versionId = 'v1'): ReferenceSnapshot => ({
  artifactId: 'sheet-1',
  domain: 'sheet',
  versionId,
  revision: 1,
  contentHash: 'a'.repeat(64),
  content: { cells },
  dependencies: [],
});
const provides: ProvidedCitationDeclaration[] = [
  {
    target: { kind: 'cell', version: 1 },
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    maxProjectionBytes: 256,
    reproducible: true,
  },
  {
    target: { kind: 'artifact', version: 1 },
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    maxProjectionBytes: 2048,
    reproducible: true,
  },
];
const recipe = { schema: 'sheet-cell', version: 1, value: { unit: 'mm' } };
function source(over: Partial<CitationSourceAdapter> = {}): CitationSourceAdapter {
  return {
    listTargets: (s) => ({
      items: Object.keys((s.content as Sheet).cells).map((id) => ({
        target: { kind: 'cell', version: 1, selector: { cell: id } },
        label: id,
      })),
    }),
    checkSelector: (s, t) =>
      t.kind === 'artifact' ||
      Object.hasOwn((s.content as Sheet).cells, (t.selector as { cell: string }).cell)
        ? []
        : ['no such cell'],
    project: async (s, request) =>
      request.usage === 'value'
        ? {
            bytes: quantityFormat.encode({
              amount: String(
                (s.content as Sheet).cells[(request.target.selector as { cell: string }).cell],
              ),
              unit: 'mm',
              scale: 0,
            }),
            requires: [],
          }
        : { bytes: png(2, 2), requires: [{ name: 'font', digest: 'b'.repeat(64) }] },
    compareTargets: (a, b, t) => {
      const id = (t.selector as { cell: string }).cell;
      const before = (a.content as Sheet).cells[id],
        after = (b.content as Sheet).cells[id];
      return after === undefined ? 'removed' : before === after ? 'same' : 'changed';
    },
    ...over,
  };
}
const options = {
  domain: 'sheet',
  provides,
  validate: isSheet,
  registry: defaultRepresentationRegistry(),
};
const signal = () => new AbortController().signal;
const cell = (id: string) => ({ kind: 'cell', version: 1, selector: { cell: id } });

describe('checked citation source (O2a)', () => {
  it('lists, checks and projects declared targets only', async () => {
    const s = checkedCitationSource(source(), options);
    const listed = s.listTargets(snapshot({ a1: 12 }), { kind: 'cell', version: 1 });
    expect(listed.items).toEqual([{ target: cell('a1'), label: 'a1' }]);
    expect(Object.isFrozen(listed.items[0].target)).toBe(true);
    expect(() => s.listTargets(snapshot({ a1: 1 }), { kind: 'row', version: 1 })).toThrow(
      /Undeclared/,
    );
    expect(() => s.listTargets(snapshot({ a1: 1 }), { kind: 'cell', version: 2 })).toThrow();
    const projected = await s.project(
      snapshot({ a1: 12 }),
      { target: cell('a1'), usage: 'value', representation: QUANTITY_REPRESENTATION, recipe },
      signal(),
    );
    expect(quantityFormat.decode(projected.bytes)).toEqual({ amount: '12', unit: 'mm', scale: 0 });
  });
  it('C3: refuses a selector the source Editor rejects before projecting', async () => {
    let projected = false;
    const s = checkedCitationSource(
      source({
        project: async () => {
          projected = true;
          return { bytes: new Uint8Array(), requires: [] };
        },
      }),
      options,
    );
    await expect(
      s.project(
        snapshot({ a1: 1 }),
        { target: cell('zz'), usage: 'value', representation: QUANTITY_REPRESENTATION, recipe },
        signal(),
      ),
    ).rejects.toThrow(/selector/);
    expect(projected).toBe(false);
  });
  it('refuses undeclared usage or representation, other domains and invalid content', async () => {
    const s = checkedCitationSource(source(), options);
    for (const request of [
      { target: cell('a1'), usage: 'display', representation: QUANTITY_REPRESENTATION, recipe },
      { target: cell('a1'), usage: 'value', representation: IMAGE_PNG_REPRESENTATION, recipe },
      {
        target: cell('a1'),
        usage: 'value',
        representation: QUANTITY_REPRESENTATION,
        recipe: { ...recipe, value: { x: Number.NaN } },
      },
    ] as const)
      await expect(s.project(snapshot({ a1: 1 }), request as never, signal())).rejects.toThrow();
    await expect(
      s.project(
        { ...snapshot({ a1: 1 }), domain: 'other' },
        { target: cell('a1'), usage: 'value', representation: QUANTITY_REPRESENTATION, recipe },
        signal(),
      ),
    ).rejects.toThrow(/snapshot/);
  });
  it('bounds, copies and validates the projected bytes', async () => {
    const shared = quantityFormat.encode({ amount: '5', unit: 'mm', scale: 0 });
    const s = checkedCitationSource(
      source({ project: async () => ({ bytes: shared, requires: [] }) }),
      options,
    );
    const request = {
      target: cell('a1'),
      usage: 'value' as const,
      representation: QUANTITY_REPRESENTATION,
      recipe,
    };
    const out = await s.project(snapshot({ a1: 1 }), request, signal());
    shared[0] = 0;
    expect(out.bytes[0]).toBe('{'.charCodeAt(0));
    const tooBig = checkedCitationSource(
      source({ project: async () => ({ bytes: new Uint8Array(257), requires: [] }) }),
      options,
    );
    await expect(tooBig.project(snapshot({ a1: 1 }), request, signal())).rejects.toThrow(/limit/);
    const hostBound = checkedCitationSource(source(), { ...options, maxBytes: 4 });
    await expect(hostBound.project(snapshot({ a1: 1 }), request, signal())).rejects.toThrow(
      /limit/,
    );
    const garbage = checkedCitationSource(
      source({
        project: async () => ({ bytes: new TextEncoder().encode('{"amount":1}'), requires: [] }),
      }),
      options,
    );
    await expect(garbage.project(snapshot({ a1: 1 }), request, signal())).rejects.toThrow();
    const badDeps = checkedCitationSource(
      source({ project: async () => ({ bytes: png(), requires: [{ name: 'f', digest: 'x' }] }) }),
      options,
    );
    await expect(
      badDeps.project(
        snapshot({ a1: 1 }),
        {
          target: { kind: 'artifact', version: 1, selector: null },
          usage: 'display',
          representation: IMAGE_PNG_REPRESENTATION,
          recipe,
        },
        signal(),
      ),
    ).rejects.toThrow(/dependencies/);
  });
  it('stops on abort and on revocation', async () => {
    const controller = new AbortController();
    let revoked = false;
    const s = checkedCitationSource(
      source({
        project: async (snap, request, sig) => {
          controller.abort();
          return source().project(snap, request, sig);
        },
      }),
      {
        ...options,
        assertActive: () => {
          if (revoked) throw new Error('revoked');
        },
      },
    );
    const request = {
      target: cell('a1'),
      usage: 'value' as const,
      representation: QUANTITY_REPRESENTATION,
      recipe,
    };
    await expect(s.project(snapshot({ a1: 1 }), request, controller.signal)).rejects.toThrow(
      /Abort/,
    );
    revoked = true;
    expect(() => s.checkSelector(snapshot({ a1: 1 }), cell('a1'))).toThrow('revoked');
  });
  it('does not project when the registration is revoked while the selector is checked', async () => {
    let revoked = false,
      projected = false;
    const s = checkedCitationSource(
      source({
        checkSelector: () => {
          revoked = true;
          return [];
        },
        project: async (snap, request, sig) => {
          projected = true;
          return source().project(snap, request, sig);
        },
      }),
      {
        ...options,
        assertActive: () => {
          if (revoked) throw new Error('revoked');
        },
      },
    );
    const request = {
      target: cell('a1'),
      usage: 'value' as const,
      representation: QUANTITY_REPRESENTATION,
      recipe,
    };
    await expect(
      s.project(snapshot({ a1: 1 }), request, new AbortController().signal),
    ).rejects.toThrow('revoked');
    expect(projected).toBe(false);
  });
  it('C6: compares targets by stable ID only and checks the answer', () => {
    const s = checkedCitationSource(source(), options);
    expect(s.compareTargets(snapshot({ a1: 1 }), snapshot({ a1: 1 }, 'v2'), cell('a1'))).toBe(
      'same',
    );
    expect(s.compareTargets(snapshot({ a1: 1 }), snapshot({ a1: 2 }, 'v2'), cell('a1'))).toBe(
      'changed',
    );
    expect(s.compareTargets(snapshot({ a1: 1 }), snapshot({ b1: 1 }, 'v2'), cell('a1'))).toBe(
      'removed',
    );
    const lying = checkedCitationSource(
      source({ compareTargets: () => 'similar' as never }),
      options,
    );
    expect(() =>
      lying.compareTargets(snapshot({ a1: 1 }), snapshot({ a1: 1 }), cell('a1')),
    ).toThrow();
    expect(() =>
      s.compareTargets(
        snapshot({ a1: 1 }),
        { ...snapshot({ a1: 1 }), artifactId: 'sheet-2' },
        cell('a1'),
      ),
    ).toThrow(/Different/);
  });
});

// ---- destination --------------------------------------------------------------------------------

type Deck = {
  slots: {
    id: string;
    kind: 'frame' | 'text';
    citation?: { schemaVersion: 1; citationId: string; handle: string };
  }[];
};
const isDeck = (v: unknown): v is Deck => !!v && Array.isArray((v as Deck).slots);
const accepts: AcceptedCitationDeclaration[] = [
  {
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    destination: { address: { kind: 'slide-frame', version: 1 }, placement: 'object' },
  },
  {
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    destination: { address: { kind: 'slide-text', version: 1 }, placement: 'inline' },
  },
];
const placeOf = (slot: Deck['slots'][number]): CitationPlace =>
  slot.kind === 'frame'
    ? { address: { kind: 'slide-frame', version: 1, value: slot.id }, placement: 'object' }
    : { address: { kind: 'slide-text', version: 1, value: slot.id }, placement: 'inline' };
const setSlot = (deck: Deck, id: string, citation: Deck['slots'][number]['citation']): Deck => ({
  slots: deck.slots.map((s) => (s.id === id ? { ...s, citation } : s)),
});
function destination(
  over: Partial<CitationDestinationAdapter<Deck>> = {},
): CitationDestinationAdapter<Deck> {
  const command = (label: string, apply: (d: Deck) => Deck) => ({
    type: `citation.${label}`,
    label,
    apply,
  });
  const slotId = (place: CitationPlace) => place.address.value as string;
  const holder = (d: Deck, citationId: string) =>
    d.slots.find((s) => s.citation?.citationId === citationId)!;
  return {
    withoutCitations: (d) => ({ slots: d.slots.map(({ citation: _c, ...slot }) => slot) }),
    list: (d) =>
      d.slots.flatMap((s): HeldCitation[] =>
        s.citation ? [{ ...s.citation, place: placeOf(s) }] : [],
      ),
    checkPlace: (d, place) => {
      const slot = d.slots.find((s) => s.id === slotId(place));
      return !slot ? ['no such slot'] : slot.citation ? ['slot taken'] : [];
    },
    insert: (_d, place, ref) =>
      command('insert', (d) => setSlot(d, slotId(place), { schemaVersion: 1, ...ref })),
    update: (_d, citationId, handle) =>
      command('update', (d) =>
        setSlot(d, holder(d, citationId).id, { schemaVersion: 1, citationId, handle }),
      ),
    move: (_d, citationId, place, handle) =>
      command('move', (d) => {
        const old = holder(d, citationId);
        return setSlot(setSlot(d, old.id, undefined), slotId(place), {
          schemaVersion: 1,
          citationId,
          handle: handle ?? old.citation!.handle,
        });
      }),
    remove: (_d, citationId) =>
      command('remove', (d) => setSlot(d, holder(d, citationId).id, undefined)),
    duplicate: (_d, _citationId, place, ref) =>
      command('duplicate', (d) => setSlot(d, slotId(place), { schemaVersion: 1, ...ref })),
    ...over,
  };
}
const deck = (): Deck => ({
  slots: [
    { id: 'f1', kind: 'frame' },
    { id: 'f2', kind: 'frame' },
    { id: 't1', kind: 'text' },
  ],
});
const frame = (id: string): CitationPlace => ({
  address: { kind: 'slide-frame', version: 1, value: id },
  placement: 'object',
});
const destOptions = {
  accepts,
  operations: ['insert', 'update', 'move', 'remove', 'duplicate'] as const,
  validate: isDeck,
};

describe('checked citation destination (O2a)', () => {
  it('C4: each operation changes exactly the named citation as in 6.6', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    let doc = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    expect(d.list(doc)).toEqual([
      { schemaVersion: 1, citationId: 'c1', handle: 'h1', place: frame('f1') },
    ]);
    doc = d.update(doc, 'c1', 'h2').apply(doc);
    expect(d.list(doc)[0].handle).toBe('h2');
    doc = d.move(doc, 'c1', frame('f2'), 'h3').apply(doc);
    expect(d.list(doc)).toEqual([
      { schemaVersion: 1, citationId: 'c1', handle: 'h3', place: frame('f2') },
    ]);
    doc = d.duplicate(doc, 'c1', frame('f1'), { citationId: 'c2', handle: 'h4' }).apply(doc);
    expect(d.list(doc).map((h) => [h.citationId, h.handle])).toEqual([
      ['c2', 'h4'],
      ['c1', 'h3'],
    ]);
    doc = d.remove(doc, 'c2').apply(doc);
    expect(d.list(doc).map((h) => h.citationId)).toEqual(['c1']);
  });
  it('refuses a place whose kind, version or placement is not accepted (carried-over check 1)', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    const ref = { citationId: 'c1', handle: 'h1' };
    // A text slot under the object placement, a frame address at a different version.
    for (const place of [
      { address: { kind: 'slide-text', version: 1, value: 't1' }, placement: 'object' },
      { address: { kind: 'slide-frame', version: 2, value: 'f1' }, placement: 'object' },
      { address: { kind: 'slide-frame', version: 1, value: 'f1' }, placement: 'inline' },
    ] as CitationPlace[]) {
      expect(() => d.insert(deck(), place, ref)).toThrow(/not accepted/);
      expect(d.checkPlace(deck(), place)).toEqual(['place not accepted by this Editor']);
    }
    expect(d.checkPlace(deck(), frame('nope'))).toEqual(['no such slot']);
    expect(() => d.insert(deck(), frame('nope'), ref)).toThrow(/not available/);
  });
  it('refuses reused citation IDs or handles and unknown citations', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    const doc = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    expect(() => d.insert(doc, frame('f2'), { citationId: 'c1', handle: 'h9' })).toThrow();
    expect(() => d.insert(doc, frame('f2'), { citationId: 'c9', handle: 'h1' })).toThrow();
    expect(() => d.update(doc, 'c1', 'h1')).toThrow();
    expect(() => d.update(doc, 'c9', 'h9')).toThrow();
    expect(() => d.remove(doc, 'c9')).toThrow();
    expect(() => d.duplicate(doc, 'c1', frame('f2'), { citationId: 'c2', handle: 'h1' })).toThrow();
  });
  it('throws when applying a command that changes more than it names', () => {
    const greedy = checkedCitationDestination(
      destination({
        insert: (_d, _place, ref) => ({
          type: 'citation.insert',
          label: 'insert',
          // Writes into every frame.
          apply: (d: Deck) => ({
            slots: d.slots.map((s) =>
              s.kind === 'frame' ? { ...s, citation: { schemaVersion: 1 as const, ...ref } } : s,
            ),
          }),
        }),
      }),
      destOptions,
    );
    const command = greedy.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' });
    expect(() => command.apply(deck())).toThrow();
    const wrongHandle = checkedCitationDestination(
      destination({
        update: (_d, citationId) => ({
          type: 'citation.update',
          label: 'update',
          apply: (d: Deck) => setSlot(d, 'f1', { schemaVersion: 1, citationId, handle: 'other' }),
        }),
      }),
      destOptions,
    );
    const start = checkedCitationDestination(destination(), destOptions)
      .insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' })
      .apply(deck());
    expect(() => wrongHandle.update(start, 'c1', 'h2').apply(start)).toThrow(/changed more/);
  });
  it('needs a new handle when a move changes the stable address (6.6)', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    const doc = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    expect(() => d.move(doc, 'c1', frame('f2'))).toThrow(/needs a new handle/);
    const moved = d.move(doc, 'c1', frame('f2'), 'h2').apply(doc);
    expect(d.list(moved)[0]).toMatchObject({ handle: 'h2', place: frame('f2') });
  });
  it('rechecks preconditions on the content a prepared command is applied to', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    const prepared = d.insert(deck(), frame('f2'), { citationId: 'c1', handle: 'h1' });
    const dup = d.insert(deck(), frame('f2'), { citationId: 'c9', handle: 'h1' });
    // Meanwhile another edit held c1 / h1 at f1.
    const changed = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    // Either the result list is malformed (two c1) or the postcondition fails; both refuse.
    expect(() => prepared.apply(changed)).toThrow();
    expect(() => dup.apply(changed)).toThrow(/changed more/);
    const copy = d.duplicate(changed, 'c1', frame('f2'), { citationId: 'c2', handle: 'h2' });
    expect(() => copy.apply(deck())).toThrow(/changed more/);
  });
  it('rechecks the place on the content the command is applied to', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    const prepared = d.insert(deck(), frame('f2'), { citationId: 'c1', handle: 'h1' });
    // Meanwhile another citation took f2
    const taken = d.insert(deck(), frame('f2'), { citationId: 'c2', handle: 'h2' }).apply(deck());
    expect(() => prepared.apply(taken)).toThrow(/not available/);
    const start = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    const move = d.move(start, 'c1', frame('f2'), 'h3');
    const blocked = d.insert(start, frame('f2'), { citationId: 'c2', handle: 'h2' }).apply(start);
    expect(() => move.apply(blocked)).toThrow(/not available/);
  });
  it('does not run the command when the registration is revoked by an earlier package call', () => {
    let revoked = false,
      ran = false;
    const d = checkedCitationDestination(
      destination({
        withoutCitations: (doc) => {
          if (ran === false && doc.slots.every((slot) => !slot.citation)) revoked = true;
          return { slots: doc.slots.map(({ citation: _c, ...slot }) => slot) };
        },
        insert: (_d, place, ref) => ({
          type: 'citation.insert',
          label: 'insert',
          apply: (doc: Deck) => {
            ran = true;
            return setSlot(doc, place.address.value as string, { schemaVersion: 1, ...ref });
          },
        }),
      }),
      {
        ...destOptions,
        assertActive: () => {
          if (revoked) throw new Error('Registration revoked');
        },
      },
    );
    const command = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' });
    expect(() => command.apply(deck())).toThrow(/revoked/);
    expect(ran).toBe(false);
  });
  it('gives package code a detached copy, so a failed preparation leaves the document as it was', () => {
    const d = checkedCitationDestination(
      destination({
        insert: (doc) => {
          (doc.slots[2] as { kind: string }).kind = 'frame';
          throw new Error('package failed');
        },
      }),
      destOptions,
    );
    const doc = deck();
    expect(() => d.insert(doc, frame('f1'), { citationId: 'c1', handle: 'h1' })).toThrow();
    expect(doc).toEqual(deck());
  });
  it('gives the validator a detached copy too', () => {
    const d = checkedCitationDestination(destination(), {
      ...destOptions,
      validate: (value: unknown): value is Deck => {
        try {
          (value as Deck).slots.push({ id: 'x', kind: 'text' });
        } catch {
          // frozen copy: the mutation fails and the caller's document is untouched
        }
        return isDeck(value);
      },
    });
    const doc = deck();
    d.list(doc);
    d.checkPlace(doc, frame('f1'));
    expect(doc).toEqual(deck());
  });
  it('does not call the command builder when an earlier package call revoked the registration', () => {
    let revoked = false,
      built = false;
    const d = checkedCitationDestination(
      destination({
        checkPlace: () => {
          revoked = true;
          return [];
        },
        insert: (_d, place, ref) => {
          built = true;
          return destination().insert(_d, place, ref);
        },
      }),
      {
        ...destOptions,
        assertActive: () => {
          if (revoked) throw new Error('Registration revoked');
        },
      },
    );
    expect(() => d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' })).toThrow(
      /revoked/,
    );
    expect(built).toBe(false);
  });
  it('refuses a prepared update after the citation moved to another address', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    const start = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    const update = d.update(start, 'c1', 'h2');
    const moved = d.move(start, 'c1', frame('f2'), 'h3').apply(start);
    expect(() => update.apply(moved)).toThrow(/changed more/);
  });
  it('accepts citation IDs and handles that equal unrelated strings in the content', () => {
    const d = checkedCitationDestination(destination(), destOptions);
    // The frame's own ID is 'f1', the same text as the new citation's ID
    const doc = d.insert(deck(), frame('f1'), { citationId: 'f1', handle: 't1' }).apply(deck());
    expect(d.list(doc)).toEqual([
      { schemaVersion: 1, citationId: 'f1', handle: 't1', place: frame('f1') },
    ]);
  });
  it('refuses a command that changes content outside citations, or a strip that keeps them', () => {
    const sloppy = checkedCitationDestination(
      destination({
        update: (_d, citationId, handle) => ({
          type: 'citation.update',
          label: 'update',
          apply: (d: Deck) => ({
            slots: d.slots.map((s) =>
              s.citation?.citationId === citationId
                ? { ...s, citation: { schemaVersion: 1 as const, citationId, handle } }
                : s.id === 't1'
                  ? { ...s, kind: 'frame' as const }
                  : s,
            ),
          }),
        }),
      }),
      destOptions,
    );
    const start = checkedCitationDestination(destination(), destOptions)
      .insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' })
      .apply(deck());
    expect(() => sloppy.update(start, 'c1', 'h2').apply(start)).toThrow(/outside citations/);
    const keeps = checkedCitationDestination(
      destination({ withoutCitations: (d) => d }),
      destOptions,
    );
    expect(() =>
      keeps.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck()),
    ).toThrow(/outside citations/);
  });
  it('makes every citation command its own Undo step and rechecks activity after the package ran', () => {
    let revoked = false;
    const d = checkedCitationDestination(
      destination({
        insert: (_d, place, ref) => ({
          type: 'citation.insert',
          label: 'insert',
          context: { origin: 'local', transactionId: 't1', mergeKey: 'typing' },
          apply: (d: Deck) => {
            revoked = true;
            return setSlot(d, place.address.value as string, { schemaVersion: 1, ...ref });
          },
        }),
      }),
      {
        ...destOptions,
        assertActive: () => {
          if (revoked) throw new Error('Registration revoked');
        },
      },
    );
    const command = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' });
    expect(command.context).toEqual({ origin: 'local', transactionId: 't1', mergeKey: undefined });
    expect(() => command.apply(deck())).toThrow(/revoked/);
  });
  it('refuses operations the package does not declare', () => {
    const d = checkedCitationDestination(destination(), { ...destOptions, operations: ['insert'] });
    const doc = d.insert(deck(), frame('f1'), { citationId: 'c1', handle: 'h1' }).apply(deck());
    expect(() => d.move(doc, 'c1', frame('f2'))).toThrow(/Unsupported citation operation: move/);
    expect(() => d.duplicate(doc, 'c1', frame('f2'), { citationId: 'c2', handle: 'h2' })).toThrow(
      /Unsupported/,
    );
  });
  it('refuses a malformed list from the package', () => {
    const bad = checkedCitationDestination(
      destination({
        list: () => [
          { schemaVersion: 1, citationId: 'c1', handle: 'h1', place: frame('f1') },
          { schemaVersion: 1, citationId: 'c1', handle: 'h2', place: frame('f2') },
        ],
      }),
      destOptions,
    );
    expect(() => bad.list(deck())).toThrow(/Invalid citation list/);
  });
});
