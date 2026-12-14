// Internal D1 adapter. Never expose snapshots or batches
// to a client. The subject's DO serializes publication with issuer revocation.
export async function snapshot(db, subject, deadlines) {
  const select = (sql) => db.prepare(sql).bind(subject);
  const [entries, grants, artifacts, clock] = await db.batch([
    select('SELECT * FROM host_entry WHERE owner=? ORDER BY rowid LIMIT 4097'),
    select("SELECT id FROM access_grant WHERE subject=? AND active=1 AND product='oep'"),
    select("SELECT id,head FROM artifact WHERE owner=? AND product='oep'"),
    select('SELECT count(*) AS revision FROM host_event WHERE subject=?'),
  ]);
  if (entries.results.length > 4096) throw Error('trial storage limit');
  return {
    entries: entries.results,
    grants: grants.results
      .filter((g) => deadlines.has(g.id))
      .map(({ id }) => ({ id, expires: deadlines.get(id) })),
    artifacts: artifacts.results,
    revision: clock.results[0].revision,
  };
}

// The guard is a CHECK on the audit insert itself. A false guard must abort
// the entire batch, not merely affect zero rows and allow subsequent writes.
export async function publish(db, subject, plan, grantDeadline) {
  const { user, action, id, request, revision, writes, base, author, until, expected } = plan;
  const conditions = [];
  const values = [];
  const guard = (sql, ...args) => {
    conditions.push(sql);
    values.push(...args);
  };
  function active(principal, expires) {
    if (principal.owner !== subject) throw Error('wrong owner');
    guard(
      `EXISTS(SELECT 1 FROM identity i JOIN entitlement e ON e.subject=i.id
      WHERE i.id=? AND i.epoch=? AND e.product='oep' AND e.enabled=1 AND e.epoch=?
      AND NOT EXISTS(SELECT 1 FROM identity_hold WHERE subject=i.id))`,
      subject,
      principal.identityEpoch,
      principal.productEpoch,
    );
    guard("unixepoch('subsec')*1000<?", expires);
    if (principal.role === 'human') {
      guard(
        `EXISTS(SELECT 1 FROM web_session WHERE subject=? AND id=? AND expires>unixepoch('subsec')*1000)`,
        subject,
        principal.id,
      );
    } else {
      guard(
        `EXISTS(SELECT 1 FROM access_grant WHERE subject=? AND id=? AND product='oep' AND active=1)`,
        subject,
        principal.id,
      );
    }
  }
  if (user.role === 'agent') {
    if (!(action === 'create' ? user.create : action === 'prepare' && user.prepare))
      throw Error('not delegated');
  } else if (
    user.role !== 'human' ||
    !['prepare', 'accept', 'reject', 'undo', 'save'].includes(action)
  )
    throw Error('invalid decision');
  active(user, user.expires);
  if (['accept', 'reject', 'undo', 'save'].includes(action) && !Number.isSafeInteger(until))
    throw Error('unbound decision');
  // Undo is a new owner action. A disabled proposer must not veto it.
  if (action === 'accept' || action === 'reject') {
    if (!author) throw Error('unbound proposal');
    const expires = author.role === 'agent' ? grantDeadline : author.expires;
    if (!Number.isSafeInteger(expires)) return { saved: false };
    active(author, expires);
  }
  if (until !== undefined) guard("unixepoch('subsec')*1000<?", until);
  guard('(SELECT count(*) FROM host_event WHERE subject=?)=?', subject, revision);
  if (action !== 'create') {
    guard(
      "EXISTS(SELECT 1 FROM artifact WHERE id=? AND owner=? AND product='oep' AND head=?)",
      id,
      subject,
      base,
    );
  }
  for (const { collection, id: key, body, tag } of expected)
    guard(
      'EXISTS(SELECT 1 FROM host_entry WHERE owner=? AND collection=? AND id=? AND tag=? AND body=?)',
      subject,
      collection,
      key,
      tag,
      body,
    );
  const names = JSON.stringify(plan.objects ?? []);
  if (plan.objects?.length)
    guard(
      "(SELECT count(*)=? FROM body_object WHERE state!='deleting' AND name IN (SELECT value FROM json_each(?)))",
      plan.objects.length,
      names,
    );
  const event = db
    .prepare(
      `INSERT INTO host_event(subject,revision,actor,action,artifact,request,allowed)
    VALUES (?,?,?,?,?,?,(${conditions.join(' AND ')}))`,
    )
    .bind(subject, revision + 1, user.role + '/' + user.id, action, id, request, ...values);
  const statements = [event];
  if (plan.objects?.length)
    statements.push(
      db
        .prepare(
          "UPDATE body_object SET state='live' WHERE name IN (SELECT value FROM json_each(?))",
        )
        .bind(names),
    );
  if (plan.usage)
    statements.unshift(
      db
        .prepare('INSERT INTO storage_event VALUES (?,?,?,?)')
        .bind(plan.usage.attempt, subject, revision + 1, plan.usage.storageBytes),
    );
  if (action === 'create')
    statements.push(db.prepare("INSERT INTO artifact VALUES (?,?,'oep',1)").bind(id, subject));
  if (action === 'accept' || action === 'undo' || action === 'save')
    statements.push(
      db
        .prepare("UPDATE artifact SET head=head+1 WHERE owner=? AND id=? AND product='oep'")
        .bind(subject, id),
    );
  for (const { collection, id: key, body, tag } of writes) {
    const upsert =
      collection === 'head' || collection === 'proposal'
        ? ' ON CONFLICT(owner,collection,id) DO UPDATE SET body=excluded.body,tag=excluded.tag'
        : '';
    statements.push(
      db
        .prepare('INSERT INTO host_entry VALUES(?,?,?,?,?)' + upsert)
        .bind(subject, collection, key, body, tag),
    );
  }
  try {
    await db.batch(statements);
    return { saved: true };
  } catch (e) {
    if (String(e).includes('publication_authorized')) return { saved: false };
    throw e;
  }
}
