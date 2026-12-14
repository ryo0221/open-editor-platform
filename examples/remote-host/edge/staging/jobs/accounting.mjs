import { check } from '../../../failure.mjs';

// D1 serializes the check and reservation. Charge the upper bound until the
// publication batch supplies the exact bytes, even across UTC rollovers.
export async function hold(db, { attempt, owner, at }, { capacity, ceiling }) {
  const utc = new Date(at).toISOString();
  const result = await db
    .prepare(
      `
    INSERT INTO storage_hold
      SELECT ?1,?2,?3,?4,?5,?5,'reserved'
      FROM (SELECT
        COALESCE(sum(charged),0) AS gm,
        COALESCE(sum(charged) FILTER(WHERE day=?3),0) AS gd,
        COALESCE(sum(charged) FILTER(WHERE subject=?2),0) AS pm,
        COALESCE(sum(charged) FILTER(WHERE subject=?2 AND day=?3),0) AS pd
        FROM storage_hold WHERE month=?4)
      WHERE gm+?5<=?6 AND gd+?5<=?7 AND pm+?5<=?8 AND pd+?5<=?9
  `,
    )
    .bind(
      attempt,
      owner,
      utc.slice(0, 10),
      utc.slice(0, 7),
      ceiling,
      capacity.globalMonth,
      capacity.globalDay,
      capacity.personMonth,
      capacity.personDay,
    )
    .run();
  check(result.meta.changes === 1, 'resource-limit:storage', 429);
}
// Only called when we have positive evidence that no publication is possible.
export const unused = (db, attempt) =>
  db
    .prepare(
      "UPDATE storage_hold SET state='unused',charged=0 WHERE attempt=? AND state='reserved'",
    )
    .bind(attempt)
    .run();
