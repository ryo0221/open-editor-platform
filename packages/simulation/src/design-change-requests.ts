/**
 * The requests behind the faces a generation's changed dimensions move (#374): the parent's
 * shape once, and one shape for each changed dimension. Every one of them is a request of its
 * own in the line of the source (`request-line.ts`), so with whatever else is asked of that
 * source no more than the line allows are out at a time, the parent's shape included. Pure:
 * no view state, and nothing is kept here.
 */
import type { RequestLine } from './request-line';

export function askChangeComparisons<Shape, Result>(
  line: RequestLine,
  ask: {
    parameterIds: readonly string[];
    /** The parent's shape: asked once, before any dimension. */
    before(): Promise<Shape>;
    /** The parent with this dimension alone changed. */
    variant(parameterId: string): Promise<Shape>;
    compare(before: Shape, variant: Shape): Result;
    /** The dimension looked at when a turn comes: it is asked next, if it still waits. */
    first?(): string | undefined;
    /** Asked when each turn comes: where it says no, nothing more is requested. */
    wanted(): boolean;
    /** What was asked could not be had: a request that threw, at once or later. */
    failed(): Shape;
    done(parameterId: string, result: Result): void;
  },
): void {
  const waiting = [...ask.parameterIds];
  if (!waiting.length) return;
  const safely = (request: () => Promise<Shape>) =>
    Promise.resolve()
      .then(request)
      .catch(() => ask.failed());
  let before: Promise<Shape> | undefined;
  // The parent's shape takes a turn of its own: a dimension's turn only asks for its variant,
  // and reads the parent's shape from the request already made.
  line(
    async () => {
      before = safely(ask.before);
      await before;
    },
    false,
    ask.wanted,
  );
  for (let turn = waiting.length; turn > 0; turn -= 1)
    line(
      async () => {
        // Its turn came after the parent's turn was dropped: nothing was asked, nothing is.
        if (!before) return;
        const at = waiting.indexOf(ask.first?.() ?? '');
        const [parameterId] = waiting.splice(Math.max(at, 0), 1);
        const is = await safely(() => ask.variant(parameterId));
        const was = await before;
        if (ask.wanted()) ask.done(parameterId, ask.compare(was, is));
      },
      false,
      ask.wanted,
    );
}
