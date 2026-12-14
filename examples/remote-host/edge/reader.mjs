export async function reader(db, subject, auth) {
  const { delegation, artifacts, identityEpoch, productEpoch } = auth.props;
  if (!Array.isArray(artifacts) || !artifacts.every((id) => typeof id === 'string')) return null;
  // Only an activated delegation can read. Resolve the current owner
  // and intersect with the consented IDs, never a client-supplied list.
  const row = await db
    .prepare(
      `
            SELECT g.subject AS owner, (SELECT json_group_array(a.id) FROM artifact a
              WHERE a.owner=g.subject AND a.product=g.product
              AND (a.id IN (SELECT value FROM json_each(?)) OR EXISTS (
                SELECT 1 FROM host_event h WHERE h.subject=g.subject AND h.action='create'
                AND h.actor='agent/'||g.id AND h.artifact=a.id))) AS ids
            FROM access_grant g JOIN identity i ON i.id=g.subject
            JOIN entitlement e ON e.subject=g.subject AND e.product=g.product
            WHERE g.id=? AND g.subject=? AND g.product='oep' AND g.active=1
              AND i.epoch=? AND e.epoch=? AND e.enabled=1
              AND NOT EXISTS(SELECT 1 FROM identity_hold WHERE subject=g.subject)`,
    )
    .bind(JSON.stringify(artifacts), delegation, subject, identityEpoch, productEpoch)
    .first();
  return (
    row && {
      id: delegation,
      owner: row.owner,
      role: 'agent',
      identityEpoch,
      productEpoch,
      create: auth.scope.includes('oep:create'),
      prepare: auth.scope.includes('oep:prepare'),
      scope: JSON.parse(row.ids).sort(),
      expires: auth.expiresAt * 1000,
    }
  );
}
